import { createContext, useContext } from "react";

/** The CSP nonce for this response (entry.server.tsx). Undefined in the browser, which hides nonces anyway. */
export const NonceContext = createContext<string | undefined>(undefined);

export function useNonce() {
  return useContext(NonceContext);
}
