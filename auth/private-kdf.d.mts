export function privateKdf(
  hash: (password: string, salt: Uint8Array) => Uint8Array | Promise<Uint8Array>,
): (request: Request) => Promise<Response>;
export function derive(request: Request): Promise<Response>;
