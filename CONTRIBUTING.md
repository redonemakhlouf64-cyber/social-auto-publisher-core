# Contributing to social-auto-publisher-core

Thank you for wanting to contribute! This project is a self-hosted social media publishing platform built on Cloudflare Workers, D1, R2, and React.

## How to contribute

1. Fork the repository and create a feature branch from `main`.
2. Make your changes (see coding standards below).
3. Run the checks: `npm run typecheck`, `npm run lint`, `npm test`.
4. Add or update tests for any new behavior.
5. Open a pull request with a clear description of what changed and why.

## Coding standards

- TypeScript strict mode throughout.
- Prettier formatting (2-space indent, no semicolons optional but consistent).
- ESLint must pass with no errors.
- All new API endpoints need validation, authorization, and tests.
- No secrets, tokens, or credentials in code or commits.
- New platform adapters must implement the `SocialAdapter` interface (`backend/src/adapters/base.ts`).
- Document public API changes in this README.

## Repository research & license note

This project is MIT-licensed. Architectural inspiration was drawn from open-source social publishers (notably `social0-oss` and `letmepost.dev`), but no copyleft (AGPL/GPL) source was copied. If you adapt code from another project, verify its license is compatible with MIT and preserve required attribution.

## Security

Do not disclose vulnerabilities publicly. See [SECURITY.md](./SECURITY.md).

## License

By contributing, you agree your contributions are licensed under the MIT License.
