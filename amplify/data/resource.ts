import { type ClientSchema, a, defineData } from '@aws-amplify/backend';

// One shared record per tagged role. No sign-in: the site reads and writes
// as a guest, so every device that opens the site sees the same tags.
// roleId is the site's stable key for a role (title + employer).
const schema = a.schema({
  SharedTag: a
    .model({
      roleId: a.string().required(),
      tag: a.string(),          // "interested" | "not" | ""
      applied: a.boolean(),
    })
    .identifier(['roleId'])
    .authorization((allow) => [allow.guest()]),
});

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: { defaultAuthorizationMode: 'identityPool' },
});
