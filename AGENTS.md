# Agents

Read README.md first: it holds the acceptance criteria, the API and the known trade offs. Tests: `npm test`.

## LogiShell rules

* Start with `node ~/dev/logishell/logishell-root/assembly/entry.mjs mini-app-kit` from [Root](https://github.com/LogiShell/Root). Decisions and coordination live in [Blueprint](https://github.com/LogiShell/blueprint/blob/main/AGENTS.md), the catalog in [REPOSITORIES.md](https://github.com/LogiShell/blueprint/blob/main/REPOSITORIES.md), names in [GLOSSARY.md](https://github.com/LogiShell/blueprint/blob/main/GLOSSARY.md). Shared steps go through [Blueprint #4](https://github.com/LogiShell/blueprint/issues/4).
* Before an edit call `log_status`, then `log_claim` with resource `mini-app-kit`. Renew every 10 minutes, `log_release` when done.
* Commits and PR titles in English, no agent footer or Co-Authored-By line, no em or en dash in prose.
* A new app is one line in `src/apps.js`. Schema changes go through `src/schema.js` with a test first. Secrets only in Doppler.
