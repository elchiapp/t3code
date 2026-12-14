/** Optional private build preference, shared by the mobile picker and incoming links. */
export const defaultThreadHost = () =>
  process.env.EXPO_PUBLIC_T3_DEFAULT_THREAD_ENVIRONMENT_ID?.trim();
