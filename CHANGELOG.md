# Changelog

Callers pin this repository's reusable workflows by full commit SHA. Each entry below names the
change a caller sees when it moves its pin past that change, and the action it must take first.

## Unreleased

### Publication hygiene catches more home-path leaks (breaking)

The `Reject committed bytecode and local home paths` step now also fails on:

- a home path that ends at the user name, such as `HOME=/home/<name>` or `ENV HOME=/home/<name>`;
- a home path after a compiler or linker flag (`-I`, `-L`), or glued to a word in a log line;
- a path that only contains a `home` or `Users` directory and a name after it, such as
  `docs/home/<page>`;
- JSON with escaped slashes (`\/`);
- UTF-16 and UTF-32 text files, and UTF-16 strings inside binaries.

`http` and `https` URL paths (`https://<host>/home/<page>`) and paths that start with `./`, `../`
or `~/` still pass; other URL schemes, such as `ssh:` or `smb:`, are scanned.

**Caller action required.** A container image that sets its service user's home, such as
`ENV HOME=/home/<service>` in a `Dockerfile`, now fails. Declare the service account in
`.publication-hygiene-allowlist` with one line, before moving the pin:

```text
account: <service>
```

The name is exempt as a whole path segment, with exactly that case, in every file. A person's home
path still fails, in the same file too. Do not list the `Dockerfile` path instead: a path entry
stops checking the whole file. See `docs/interfaces.md`, "Publication hygiene".
