// Production: same-origin API — an empty apiUrl makes every call relative, so a prod build can never talk to localhost.
export const environment = {
  production: true,
  apiUrl: '',
};
