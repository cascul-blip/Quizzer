import * as z from "zod/mini";
import type { ServerMsg } from "./protocol.ts";
import { isHostView, isPhoneView } from "./view-schemas.ts";

export type ReceivedServerMessage = ServerMsg | { type: "connection.messageInvalid" };
const invalidMessage: ReceivedServerMessage = { type: "connection.messageInvalid" };

const patchPath = z.array(z.union([z.string(), z.int()]));
const patch = z.object({ type: z.literal("player.patch"), ops: z.array(z.union([z.tuple([patchPath, z.unknown()]), z.tuple([patchPath])])) });
const control = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), serverId: z.string() }),
  z.object({ type: z.literal("joined"), token: z.string(), playerId: z.string(), images: z.optional(z.array(z.string())) }),
  z.object({ type: z.literal("kicked") }),
  z.object({ type: z.literal("resumeFailed") }),
  z.object({ type: z.literal("error"), message: z.string() }),
]);

function parseServerMessage(value: unknown): ReceivedServerMessage {
  if (!value || typeof value !== "object" || !("type" in value)) return invalidMessage;
  switch (value.type) {
    case "player.state":
      return "view" in value && isPhoneView(value.view) ? { type: "player.state", view: value.view } : invalidMessage;
    case "player.patch": {
      const result = patch.safeParse(value);
      return result.success ? result.data : invalidMessage;
    }
    case "host.state":
      return "view" in value && isHostView(value.view) ? { type: "host.state", view: value.view } : invalidMessage;
    default: {
      const result = control.safeParse(value);
      return result.success ? result.data : invalidMessage;
    }
  }
}

export function decodeServerMessage(frame: unknown): ReceivedServerMessage {
  if (typeof frame !== "string") return invalidMessage;
  let value: unknown;
  try {
    value = JSON.parse(frame);
  } catch {
    return invalidMessage;
  }
  return parseServerMessage(value);
}
