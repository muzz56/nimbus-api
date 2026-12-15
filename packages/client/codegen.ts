import type { CodegenConfig } from '@graphql-codegen/cli';

/**
 * Generates TypedDocumentNodes for every operation in operations/*.graphql.
 * Apollo's useQuery/useMutation/useSubscription infer variables and results from them.
 *
 * Frontends can copy this file and point `schema` at either:
 *   - the published SDL: https://raw.githubusercontent.com/muzz56/nimbus-api/main/packages/client/schema.graphql
 *   - or the live endpoint (introspection): https://nimbus-api-omega.vercel.app/api/graphql
 */
const config: CodegenConfig = {
  schema: './schema.graphql',
  documents: ['./operations/**/*.graphql'],
  ignoreNoDocuments: false,
  generates: {
    './src/gql/': {
      preset: 'client',
      presetConfig: { fragmentMasking: false },
      config: {
        enumsAsTypes: true,
        useTypeImports: true,
        scalars: { DateTime: 'string', JSON: 'Record<string, unknown>' },
        skipTypename: false,
        nonOptionalTypename: true,
      },
    },
  },
};

export default config;
