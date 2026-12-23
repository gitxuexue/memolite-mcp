# Distribution and registry publication

The supported installation source is the project's public GitHub Release. No remote memory database or unauthenticated service is exposed.

The current `server.json` is a **manual-installation** manifest. The official MCP Registry supports metadata that links to a public HTTPS installation website without claiming a package or remote transport. The release workflow uses GitHub OIDC on version tags only; the official publisher is pinned and its artifact is verified using Sigstore before execution. Registry acceptance is independently visible through the official catalog.

- [Official registry requirements](https://github.com/modelcontextprotocol/registry/blob/main/docs/reference/server-json/official-registry-requirements.md)
- [Official GitHub OIDC workflow](https://modelcontextprotocol.io/registry/github-actions)

## npm distribution (maintainer only)

The package has the required `mcpName` ownership marker and a standard npm executable entrypoint. Publishing requires ownership of the npm package name and npm's independent authenticated publishing process; GitHub access does not grant that ownership. Confirm the name and account first.

```sh
npm whoami
npm run check
npm pack --dry-run
npm publish --access public
npm view memolite-mcp@3.1.1 version dist.integrity
```

If the package is not yet published, the last command cannot succeed, and neither the README nor the live manifest should advertise an npm installation. Once the public registry confirms the correct version and ownership marker, the maintainer may switch to an npm descriptor of the following form (illustrative, not the current distribution):

```json
{
  "registryType": "npm",
  "identifier": "memolite-mcp",
  "version": "3.1.1",
  "transport": { "type": "stdio" }
}
```

Use npm's trusted publishing for subsequent releases if the package owner configures it. Do not store tokens in this repository. Validate the new metadata against the official Registry schema, and verify the public catalog entry and actual `npx` installation before advertising them.

- [npm publishing requirements](https://docs.npmjs.com/creating-and-publishing-unscoped-public-packages/)
- [npm trusted publishers](https://docs.npmjs.com/trusted-publishers/)
- [MCP package types and ownership marker](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/package-types.mdx)
