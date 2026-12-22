export function deriveNative(request: Request): Promise<Response>;
declare const binding: { fetch: typeof deriveNative };
export default binding;
