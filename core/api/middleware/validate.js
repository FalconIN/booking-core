import { badRequest } from '../../lib/errors.js';

// zod schema for body/query/params declared alongside each route. Unknown
// fields rejected (hard rule: the schema itself should use .strict() /
// z.object({...}).strict() for request bodies).
export function validationMiddleware(schema) {
  return (req, res, next) => {
    if (!schema) return next();
    const toValidate = {};
    if (schema.body) toValidate.body = req.body;
    if (schema.query) toValidate.query = req.query;
    if (schema.params) toValidate.params = req.params;

    for (const key of ['body', 'query', 'params']) {
      if (!schema[key]) continue;
      const result = schema[key].safeParse(req[key]);
      if (!result.success) {
        next(badRequest(`Invalid ${key}`, result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))));
        return;
      }
      req[key] = result.data;
    }
    next();
  };
}
