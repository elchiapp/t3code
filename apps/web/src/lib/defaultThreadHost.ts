/** Optional private build preference. Use the paired environment ID, never a display name. */
export const defaultThreadHost = () =>
  import.meta.env.VITE_T3_DEFAULT_THREAD_ENVIRONMENT_ID?.trim();
