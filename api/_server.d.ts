declare module './_server.mjs' {
  export function createApiApp(): Promise<(req: unknown, res: unknown) => void>;
}
