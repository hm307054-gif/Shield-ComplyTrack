// Vite injects the configured API base at dev server startup or build time.
export const API_URL = (
  import.meta.env.VITE_API_URL?.trim() || "http://127.0.0.1:5000"
).replace(/\/+$/, "");
