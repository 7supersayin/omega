// What main() imports late. A name taken from a package's index is bundled from the module that defines it
// (scripts/bundle-direct-imports.mjs); `import()` of the index itself would bring the whole package into the bundle.
export { registerHostedSandboxProviders } from "@omega/sandbox-hosted-provider";
