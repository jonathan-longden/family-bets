/**
 * One error shape for the whole API, so a client can act on `code` and show
 * `message` to a person without ever printing a stack trace on a television.
 */
export class ApiError extends Error {
  constructor(status, code, message, detail) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.detail ? { detail: this.detail } : {}) } };
  }
}

export const badRequest = (m, d) => new ApiError(400, 'bad_request', m, d);
export const invalidCredentials = () => new ApiError(401, 'invalid_credentials', 'That username and password do not match.');
export const sessionExpired = () => new ApiError(401, 'session_expired', 'Your session has expired. Please sign in again.');
export const forbidden = (m = 'You are not allowed to do that.') => new ApiError(403, 'forbidden', m);
export const accountDisabled = () => new ApiError(403, 'account_disabled', 'This account has been disabled. Contact whoever runs the server.');
export const accountExpired = () => new ApiError(403, 'account_expired', 'This account has expired. Contact whoever runs the server.');
/* The devices come too, so an app can offer the choice of which to remove. */
export const deviceLimit = (max, devices) => new ApiError(409, 'device_limit', `This account already has ${max} device${max === 1 ? '' : 's'} registered. Remove one to add another. Signing out does not remove a device.`, { maxDevices: max, devices });
export const deviceRemoved = () => new ApiError(403, 'device_removed', 'This device was removed from the account.');
export const notFound = (m = 'Not found.') => new ApiError(404, 'not_found', m);
/* A provider that offers no permitted way in cannot be switched on. A conflict
   rather than a bad request: nothing about the request is wrong, the provider
   simply is not available to be imported from. */
export const notImportable = (m, d) => new ApiError(409, 'provider_not_importable', m, d);
/* The provider plays this in its own app or site. Not an error of Telly's, and
   not something to route around — so it is reported, with the link. */
export const webOnly = (m, d) => new ApiError(409, 'WEB_ONLY', m, d);
export const upstreamFailed = (m) => new ApiError(502, 'upstream_failed', m);
