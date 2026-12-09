import { isAvailableLayoutTheme } from './layout-theme';
import { z } from 'zod';

export const AccountId = z.string().regex(/^acct_[0-9a-f]{32}$/);
const fields = {
  name: z.string().trim().min(1, '请填写账号名称').max(60),
  track: z.string().trim().max(80),
  platformId: z.string().trim().max(100),
  notes: z.string().trim().max(1000),
};
export const AccountFields = z.strictObject(fields);
export type AccountFields = z.infer<typeof AccountFields>;
export const AccountProfile = AccountFields.extend({
  account_id: AccountId,
  layoutTheme: z.string().optional(),
  platform: z.literal('微信公众号'),
  status: z.enum(['active', 'archived']),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AccountProfile = z.infer<typeof AccountProfile>;
export const AccountDirectory = z.strictObject({
  accounts: z.array(AccountProfile),
  current: AccountId.nullable(),
});
export type AccountDirectory = z.infer<typeof AccountDirectory>;
export const EMPTY_DIRECTORY: AccountDirectory = { accounts: [], current: null };

export const accountCommands = {
  'accounts/layoutTheme': z.strictObject({ id: AccountId, theme: z.string().refine(isAvailableLayoutTheme, '请选择可用的排版风格'), expected: z.string().nullable(), migrate: z.boolean().optional() }),
  'accounts/list': z.strictObject({}),
  'accounts/create': AccountFields,
  'accounts/edit': z.strictObject({ id: AccountId, updatedAt: z.iso.datetime(), fields: AccountFields }),
  'accounts/select': z.strictObject({ id: AccountId.nullable(), expected: AccountId.nullable() }),
  'accounts/archive': z.strictObject({
    id: AccountId,
    expected: AccountId.nullable(),
    updatedAt: z.iso.datetime(),
  }),
  'accounts/restore': z.strictObject({ id: AccountId, updatedAt: z.iso.datetime() }),
};
export type AccountCommand = keyof typeof accountCommands;
export const ScopedRequest = z.strictObject({
  account_id: AccountId.nullable(),
  method: z.string().min(1),
  editTicket: z.uuid().optional(),
  payload: z.unknown(),
});
