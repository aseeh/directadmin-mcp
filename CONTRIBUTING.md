# Contributing

For the full test suite use Linux and Node.js 22.18+ (Node 24 recommended). Run these checks from the repository root.

```sh
npm ci --ignore-scripts
npm run check
npm test
```

Tests launch the MCP server over stdio with temporary home directories and a simulated panel. No hosting account is required. Keep tests offline and use example.com and dummy credentials in fixtures.

For new operations, document the DirectAdmin endpoint and the impact on user data. Include a test for the success path and a test for refusal or malformed input. Keep mutations behind preview and apply. Keep passwords, keys and raw error responses out of tool results and logs.

In pull requests, describe the behavior, how to verify it and which tests you ran. Use synthetic examples and remove any customer data from transcripts.

Run `npm run test:package` to check a production-only installation from a local tarball. It requires access to npm dependencies. Keep the published file list limited to the CLI, compiled JavaScript and public documentation.
