import { defineAuth } from '@aws-amplify/backend';

// Email sign-in. Each person's tags are private to their own account.
export const auth = defineAuth({
  loginWith: { email: true },
});
