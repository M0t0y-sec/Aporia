import type {
  CompleteStructuredParams,
  RunWorkerParams,
  RunWorkerResult,
  StructuredResult,
} from "./contracts";
import type { RequestOperations } from "./bridge";

export interface PiBackend {
  runWorkerLoop(params: RunWorkerParams, operations: RequestOperations): Promise<RunWorkerResult>;
  completeStructured(
    params: CompleteStructuredParams,
    operations: RequestOperations,
  ): Promise<StructuredResult>;
}
