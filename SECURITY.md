# Security Policy

## Supported versions

Only the latest `main` branch receives security updates.

## Reporting a vulnerability

Please do not open a public issue for security vulnerabilities. Contact the repository owner privately (e.g. via GitHub security advisories or the email on the profile) with:

- A description of the issue and affected component(s)
- Steps to reproduce
- Potential impact
- Suggested remediation (if any)

## Security measures implemented

- OAuth state validation and PKCE where supported
- OAuth tokens and credentials encrypted at rest (AES-256-GCM, key from `ENCRYPTION_KEY`)
- Secret management through Cloudflare secrets (`wrangler secret put`); never in code or frontend
- API key authentication for the REST API
- Input validation on all endpoints
- Request rate limiting
- Access control (owner-only operations)
- Audit logs for publishing actions
- Secure error handling (no stack traces or secrets leaked)
- Idempotent publishing (no double-posting on retry)
- Token expiration handling

## What we will never do

- Never commit API keys, OAuth secrets, access tokens, refresh tokens, or passwords
- Never expose secret tokens through API responses
- Never simulate browser logins to bypass API restrictions
- Never pretend AI generation or image generation works without configured provider credentials
