FROM golang:1.25 AS build
WORKDIR /src
COPY go.mod go.sum ./
COPY internal/benchmark/*.go ./internal/benchmark/
COPY internal/contracts/*.go ./internal/contracts/
COPY internal/host/*.go ./internal/host/
COPY internal/kernel/*.go ./internal/kernel/
COPY internal/reportserver/*.go ./internal/reportserver/
COPY internal/storage/*.go ./internal/storage/
COPY cmd/aporia-report/ ./cmd/aporia-report/
RUN CGO_ENABLED=0 GOOS=linux go build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w" -o /aporia-report ./cmd/aporia-report

FROM scratch
COPY --from=build /aporia-report /aporia-report
COPY benchmarks/v0.1/fixtures/scenarios.json /benchmarks/v0.1/fixtures/scenarios.json
WORKDIR /
USER 65532:65532
EXPOSE 8080/tcp
ENTRYPOINT ["/aporia-report"]
CMD ["-report", "/report", "-listen", "0.0.0.0:8080"]
