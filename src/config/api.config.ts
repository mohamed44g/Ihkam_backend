export const API_GLOBAL_PREFIX = 'api/v1';
export const API_VERSION = '1.0.0';

export const isDevelopmentEnvironment = (): boolean =>
  process.env.NODE_ENV === 'development';
