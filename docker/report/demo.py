"""Build and smoke-test the local report viewer, or export its Linux scratch image offline."""
import argparse
import hashlib
import io
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import uuid
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURE = pathlib.Path("benchmarks/v0.1/fixtures/scenarios.json")
SIZE_LIMIT = 3_000_000_000


def output(*args, env=None):
    return subprocess.check_output(args, cwd=ROOT, env=env, encoding="utf-8").strip()


def size_check(label, size):
    if not 0 < size <= SIZE_LIMIT:
        raise ValueError(f"{label} is outside the 3 GB limit: {size} bytes")
    print(f"{label}: {size:,} bytes", flush=True)


def packed_json(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":")).encode("utf-8")


def descriptor(kind, data):
    return {"mediaType": "application/vnd.oci." + kind, "size": len(data),
            "digest": "sha256:" + hashlib.sha256(data).hexdigest()}


def blob_name(desc):
    return "blobs/sha256/" + desc["digest"].split(":", 1)[1]


def add_bytes(tar, name, data):
    header = tarfile.TarInfo(name)
    header.size = len(data)
    header.mode = 0o444
    tar.addfile(header, io.BytesIO(data))


def add_file(tar, name, source, mode):
    header = tarfile.TarInfo(name)
    header.size = source.stat().st_size
    header.mode = mode
    with source.open("rb") as reader:
        tar.addfile(header, reader)


def export_image(destination, arch, tag, temp):
    # Exactly the two files installed by the final Dockerfile stage.
    binary = temp / "aporia-report"
    env = {**os.environ, "CGO_ENABLED": "0", "GOOS": "linux", "GOARCH": arch}
    subprocess.run(["go", "build", "-mod=readonly", "-buildvcs=false", "-trimpath", "-ldflags=-s -w",
                    "-o", str(binary), "./cmd/aporia-report"], cwd=ROOT, env=env, check=True)
    layer = temp / "rootfs.tar"
    with tarfile.open(layer, "w", format=tarfile.USTAR_FORMAT) as tar:
        for name in ("benchmarks", "benchmarks/v0.1", "benchmarks/v0.1/fixtures"):
            header = tarfile.TarInfo(name)
            header.type, header.mode = tarfile.DIRTYPE, 0o755
            tar.addfile(header)
        add_file(tar, "aporia-report", binary, 0o555)
        add_file(tar, FIXTURE.as_posix(), ROOT / FIXTURE, 0o444)
    size = layer.stat().st_size
    size_check("Uncompressed rootfs layer", size)
    digest = hashlib.sha256()
    with layer.open("rb") as reader:
        for chunk in iter(lambda: reader.read(1 << 20), b""):
            digest.update(chunk)
    layer_desc = {"mediaType": "application/vnd.oci.image.layer.v1.tar", "size": size,
                  "digest": "sha256:" + digest.hexdigest()}
    config = packed_json({
        "architecture": arch, "os": "linux",
        "config": {"User": "65532:65532", "WorkingDir": "/", "Entrypoint": ["/aporia-report"],
                   "Cmd": ["-report", "/report", "-listen", "0.0.0.0:8080"], "ExposedPorts": {"8080/tcp": {}}},
        "rootfs": {"type": "layers", "diff_ids": [layer_desc["digest"]]},
        "history": [{"created_by": "Package the Aporia report viewer and its fixture manifest"}],
    })
    config_desc = descriptor("image.config.v1+json", config)
    manifest = packed_json({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json",
                            "config": config_desc, "layers": [layer_desc]})
    manifest_desc = descriptor("image.manifest.v1+json", manifest)
    manifest_desc.update(platform={"architecture": arch, "os": "linux"},
                         annotations={"org.opencontainers.image.ref.name": tag})
    index = packed_json({"schemaVersion": 2, "mediaType": "application/vnd.oci.image.index.v1+json",
                         "manifests": [manifest_desc]})
    # The Docker archive index points to the same uncompressed OCI blobs.
    docker_index = packed_json([{"Config": blob_name(config_desc), "RepoTags": [tag],
                                 "Layers": [blob_name(layer_desc)]}])
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as f:
        pending = pathlib.Path(f.name)
    try:
        with tarfile.open(pending, "w", format=tarfile.USTAR_FORMAT) as tar:
            add_bytes(tar, "oci-layout", b'{"imageLayoutVersion":"1.0.0"}')
            add_bytes(tar, "index.json", index)
            add_bytes(tar, "manifest.json", docker_index)
            add_bytes(tar, blob_name(config_desc), config)
            add_bytes(tar, blob_name(manifest_desc), manifest)
            add_file(tar, blob_name(layer_desc), layer, 0o444)
        size_check("Exported image archive", pending.stat().st_size)
        os.replace(pending, destination)
    finally:
        pending.unlink(missing_ok=True)
    print(f"linux/{arch} {tag} {destination}")


def stage_report(source, temp):
    if source is None:
        result = subprocess.run(["go", "run", "-mod=readonly", "./cmd/aporia", "benchmark",
                                 "-out", str(temp / "generated")], cwd=ROOT, capture_output=True, encoding="utf-8")
        if result.returncode:
            raise RuntimeError(result.stderr)
        source = pathlib.Path(result.stderr.strip().splitlines()[-1]).parent
    source = source.resolve(strict=True)
    target = temp / "report"
    (target / "traces").mkdir(parents=True)
    # The ephemeral bind mount is readable by the image's numeric user on Linux.
    # The original archive keeps its permissions, including its 0600 files.
    for folder in (target, target / "traces"):
        folder.chmod(0o755)
    cases = json.loads((ROOT / FIXTURE).read_text("utf-8"))["scenarios"]
    for name in [pathlib.Path("summary.json")] + [pathlib.Path("traces", c["scenario_id"] + ".jsonl") for c in cases]:
        src = (source / name).resolve(strict=True)
        if not src.is_relative_to(source) or not src.is_file():
            raise ValueError(f"Unexpected report member {name}")
        shutil.copyfile(src, target / name)
        (target / name).chmod(0o444)
    return target


def smoke(base):
    def get(route):
        with urlopen(base + route, timeout=4) as response:
            return json.load(response)
    deadline = time.monotonic() + 15
    while True:
        try:
            health = get("/health")
            break
        except URLError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.2)
    runs = get("/runs")
    if health["data_source"] != "benchmark_archive" or health["mode"] != "replay" or len(runs) != health["run_count"]:
        raise RuntimeError("Invalid archive health or run list")
    run = next(r for r in runs if r["ledger"]["event_count"] > 0)
    route = "/runs/" + run["run_id"] + "/events"
    events = get(route)
    with urlopen(base + route + "/stream", timeout=4) as response:
        frames = response.read().decode("utf-8").strip().split("\n\n")
    if not events or len(events) != run["ledger"]["event_count"] or "event: end" not in frames[-1]:
        raise RuntimeError("Invalid replay event count or missing end event")
    replay = [json.loads(next(line[6:] for line in frame.splitlines() if line.startswith("data: "))) for frame in frames[:-1]]
    if replay != events:
        raise RuntimeError("JSON and SSE events differ")
    resume = Request(base + route + "/stream", headers={"Last-Event-ID": str(events[-1]["sequence"])})
    with urlopen(resume, timeout=4) as response:
        if response.status != 204:
            raise RuntimeError("Completed stream did not end on reconnect")
    artifacts = get("/artifacts")
    for item in artifacts:
        if get("/artifacts/" + item["artifact_hash"]) != item:
            raise RuntimeError("Artifact lookup differs from index")
    print(f"HTTP smoke passed: {len(runs)} runs, {sum(r['ledger']['event_count'] for r in runs)} events, {len(artifacts)} artifacts")


def docker_demo(source, tag, temp):
    context = output("docker", "context", "show")
    endpoint = json.loads(output("docker", "context", "inspect", context))[0]["Endpoints"]["docker"]["Host"]
    if not os.environ.get("DOCKER_CONTEXT"):
        endpoint = os.environ.get("DOCKER_HOST") or endpoint
    if not endpoint.startswith(("unix://", "npipe://")) and urlsplit(endpoint).hostname not in {"127.0.0.1", "::1", "localhost"}:
        raise RuntimeError("Select a local Docker engine for this demo")
    if output("docker", "info", "--format", "{{.OSType}}") != "linux":
        raise RuntimeError("The demo requires a local Linux container engine")
    report = stage_report(source, temp)
    subprocess.run(["docker", "build", "-f", "docker/report/Dockerfile", "-t", tag, "."], cwd=ROOT, check=True)
    size_check("Docker image", int(output("docker", "image", "inspect", "--format", "{{.Size}}", tag)))
    container = output("docker", "run", "--detach", "--read-only", "--cap-drop", "ALL",
                       "--security-opt=no-new-privileges", "-p", "127.0.0.1::8080",
                       "--mount", f"type=bind,source={report},target=/report,readonly", tag)
    try:
        port = output("docker", "port", container, "8080/tcp").splitlines()[0]
        smoke("http://" + port + "/api/v1")
    finally:
        subprocess.run(["docker", "rm", "-f", container], cwd=ROOT, check=True)
    print("Image:", tag)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--report", type=pathlib.Path, help="existing report for Docker smoke (defaults to a fresh benchmark)")
    mode.add_argument("--export", type=pathlib.Path, help="export the image tar using local Go, without a container engine")
    parser.add_argument("--arch", choices=("amd64", "arm64"), help="Linux architecture for --export (default: amd64)")
    parser.add_argument("--tag", help="image tag")
    args = parser.parse_args()
    if args.arch and not args.export:
        parser.error("--arch applies to --export")
    with tempfile.TemporaryDirectory(prefix="aporia-image-") as name:
        temp = pathlib.Path(name)
        if args.export:
            export_image(args.export.resolve(), args.arch or "amd64", args.tag or "aporia-report:local", temp)
        else:
            docker_demo(args.report, args.tag or ("aporia-report:smoke-" + uuid.uuid4().hex[:10]), temp)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError, URLError) as exc:
        print(f"aporia report demo: {exc}", file=sys.stderr)
        sys.exit(1)
