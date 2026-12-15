// Apps the kit serves pages for and reads `service` blocks from. Only repositories of the LogiShell GitHub org.
// One line per app: the id used in links (/a/<id>/...), the repository, the name in emails, the shell to open.
export const APPS = {
  slots: { repo: 'shell-slots', name: 'Слоты', shell: 'https://shell.lsh.dev/s/LogiShell/shell-slots' },
};

export const ORG = 'LogiShell';
export const BRANCH = 'main';
export const app = (id) => (Object.hasOwn(APPS, id) ? APPS[id] : null);
