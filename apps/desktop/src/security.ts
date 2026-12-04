export const securityViolations: { directive: string; blockedUri: string }[] = [];
window.addEventListener('securitypolicyviolation', (event) => {
  securityViolations.push({ directive: event.violatedDirective, blockedUri: event.blockedURI });
});
