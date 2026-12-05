import { z } from 'zod'

import { IdSchema } from '../ids'

/** C0 and C1 control characters, which a device label never needs. */
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/

export const DeviceLabelSchema = z
  .string()
  .min(1)
  .max(60)
  .refine((label) => !CONTROL_CHARACTERS.test(label), 'A label has no control characters.')

/**
 * `POST /api/devices` request (PLAN.md §3.2). The user always comes from authentication. The
 * library names the enrollment this device belongs to: the Worker refuses, before writing, a
 * library the caller does not own, so a session that changed mid-enrollment never registers this
 * device to another account (PR #5 review).
 */
export const DeviceRegisterRequestSchema = z.strictObject({
  libraryId: IdSchema,
  deviceId: IdSchema,
  label: DeviceLabelSchema,
})

export type DeviceRegisterRequest = z.infer<typeof DeviceRegisterRequestSchema>

export const DeviceResponseSchema = z.strictObject({
  device: z.strictObject({
    id: IdSchema,
    label: DeviceLabelSchema,
    registeredAt: z.number().int().nonnegative(),
  }),
})

export type DeviceResponse = z.infer<typeof DeviceResponseSchema>

/** The largest request body `POST /api/devices` reads, in bytes. */
export const MAX_DEVICE_BODY_BYTES = 2048
