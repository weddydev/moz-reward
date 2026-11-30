/** heic-decode 2.1.0 ships no types (P2-05): the two calls src/server/images/process.ts uses. */
declare module "heic-decode" {
  type Decoded = { width: number; height: number; data: Uint8ClampedArray };
  type Handle = { width: number; height: number; decode(): Promise<Decoded> };
  interface DecodeHeic {
    (opts: { buffer: Uint8Array }): Promise<Decoded>;
    all(opts: { buffer: Uint8Array }): Promise<Handle[] & { dispose(): void }>;
  }
  const decode: DecodeHeic;
  export default decode;
}
