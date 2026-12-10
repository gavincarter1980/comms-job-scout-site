import { type ClientSchema, a, defineData } from '@aws-amplify/backend';

// One record per role a signed-in person has tagged.
// roleId is the site's stable key for a role (title + employer).
const schema = a.schema({
  RoleTag: a
    .model({
      roleId: a.string().required(),
      tag: a.string(),          // "interested" | "not" | ""
      applied: a.boolean(),
    })
    .authorization((allow) => [allow.owner()]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: { defaultAuthorizationMode: 'userPool' },
});
