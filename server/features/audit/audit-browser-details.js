// Session browsers (http/routes/browsers.js): which settings an update changed. Never
// a browser's name, a URL or page content.
const fields = new Set(["name", "headless", "allowPrivateNetwork", "projectIds"]);

export function browserAuditDetails(details, event) {
  if (Array.isArray(details.fields))
    event.details.fields = [...new Set(details.fields)].filter((field) =>
      fields.has(field),
    );
}
