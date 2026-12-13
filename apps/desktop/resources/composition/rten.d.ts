export class Model {
  free(): void;
  [Symbol.dispose](): void;
  /**
   * Return the IDs of output nodes.
   *
   * Additional details about the nodes can be obtained using `node_info`.
   */
  outputIds(): Uint32Array;
  /**
   * Construct a new model from a serialized graph.
   */
  constructor(model_data: Uint8Array);
  /**
   * Execute the model, passing `input` as the tensor values for the node
   * IDs specified by `input_ids` and calculating the values of the nodes
   * specified by `output_ids`.
   */
  run(input_ids: Uint32Array, input: Tensor[], output_ids: Uint32Array): Tensor[];
  /**
   * Find the ID of a node in the graph from its name.
   */
  findNode(name: string): number | undefined;
  /**
   * Return the IDs of input nodes.
   *
   * Additional details about the nodes can be obtained using `node_info`.
   */
  inputIds(): Uint32Array;
  /**
   * Get metadata about the node with a given ID.
   *
   * This is useful for getting the input tensor shape expected by the model.
   */
  nodeInfo(id: number): NodeInfo | undefined;
}
/**
 * Metadata about a node in the model.
 */
export class NodeInfo {
  private constructor();
  free(): void;
  [Symbol.dispose](): void;
  /**
   * Returns the name of a node in the graph, if it has one.
   */
  name(): string | undefined;
  /**
   * Returns the tensor shape of a node in the graph.
   *
   * For inputs, this specifies the shape that the model expects the input
   * to have. Dimensions can be -1 if the model does not specify a size.
   *
   * Note: Ideally this would return `null` for unknown dimensions, but
   * wasm_bindgen does not support returning a `Vec<Option<i32>>`.
   */
  shape(): Int32Array | undefined;
}
/**
 * A wrapper around a multi-dimensional array model input or output.
 */
export class Tensor {
  private constructor();
  free(): void;
  [Symbol.dispose](): void;
  /**
   * Return the elements of a float tensor in their logical order.
   */
  floatData(): Float32Array | undefined;
  /**
   * Construct an int tensor from the given shape and data.
   */
  static intTensor(shape: Uint32Array, data: Int32Array): Tensor;
  /**
   * Construct a float tensor from the given shape and data.
   */
  static floatTensor(shape: Uint32Array, data: Float32Array): Tensor;
  /**
   * Create a tensor filled with non-secure random numbers.
   *
   * `seed` specifies the seed for the random number generator. This method
   * will always return the same output for a given seed.
   */
  static rand(shape: Uint32Array, seed: bigint): Tensor;
  shape(): Uint32Array;
  /**
   * Return the matrix product of this tensor and `other`.
   *
   * Only float tensors are currently supported.
   *
   * See https://onnx.ai/onnx/operators/onnx__MatMul.html.
   */
  matmul(other: Tensor): Tensor;
  /**
   * Return the elements of an int tensor in their logical order.
   */
  intData(): Int32Array | undefined;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly __wbg_model_free: (a: number, b: number) => void;
  readonly __wbg_nodeinfo_free: (a: number, b: number) => void;
  readonly __wbg_tensor_free: (a: number, b: number) => void;
  readonly model_findNode: (a: number, b: number, c: number) => number;
  readonly model_inputIds: (a: number) => [number, number];
  readonly model_new: (a: number, b: number) => [number, number, number];
  readonly model_nodeInfo: (a: number, b: number) => number;
  readonly model_outputIds: (a: number) => [number, number];
  readonly model_run: (
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
    g: number,
  ) => [number, number, number, number];
  readonly nodeinfo_name: (a: number) => [number, number];
  readonly nodeinfo_shape: (a: number) => [number, number];
  readonly tensor_floatData: (a: number) => [number, number];
  readonly tensor_floatTensor: (a: number, b: number, c: number, d: number) => number;
  readonly tensor_intData: (a: number) => [number, number];
  readonly tensor_intTensor: (a: number, b: number, c: number, d: number) => number;
  readonly tensor_matmul: (a: number, b: number) => [number, number, number];
  readonly tensor_rand: (a: number, b: number, c: bigint) => number;
  readonly tensor_shape: (a: number) => [number, number];
  readonly __wbindgen_externrefs: WebAssembly.Table;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __externref_table_dealloc: (a: number) => void;
  readonly __externref_table_alloc: () => number;
  readonly __externref_drop_slice: (a: number, b: number) => void;
  readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
  readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init(
  module_or_path:
    { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>,
): Promise<InitOutput>;
