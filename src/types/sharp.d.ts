declare module "sharp" {
  interface SharpInstance {
    raw(): SharpInstance;
    resize(width: number, height: number): SharpInstance;
    ensureAlpha(): SharpInstance;
    toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }>;
  }
  function sharp(input: string | Buffer): SharpInstance;
  export default sharp;
}
