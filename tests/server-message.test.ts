import { expect, test } from "bun:test";
import { decodeServerMessage } from "../src/shared/server-message.ts";

const invalid = { type: "connection.messageInvalid" } as const;
const decode = (value: unknown): unknown => decodeServerMessage(JSON.stringify(value));

test("validates the shape of projector snapshots", () => {
  const view = { kind: "idle", phase: "idle", join: { url: "http://localhost:8080/", qrSvg: "", address: "localhost", addresses: [], port: 8080 } };
  expect(decode({ type: "host.state", view })).toEqual({ type: "host.state", view });
  expect(decode({ type: "host.state", view: { ...view, join: { ...view.join, addresses: [{ address: 123, iface: "eth0" }] } } })).toEqual(invalid);
});

test("validates phone snapshots and patch tuples", () => {
  const view = { kind: "none", game: { title: "Sample", phase: "trail" } };
  const patch = { type: "player.patch", ops: [[["game", "title"], "New title"], [["game"]]] };
  expect(decode({ type: "player.state", view })).toEqual({ type: "player.state", view });
  expect(decode({ type: "player.state", view: { ...view, game: { ...view.game, phase: "unknown" } } })).toEqual(invalid);
  expect(decode(patch)).toEqual(patch);
  expect(decode({ type: "player.patch", ops: [[["game"], null, "extra"]] })).toEqual(invalid);
  expect(decode({ type: "player.patch", ops: [[[null], "bad path"]] })).toEqual(invalid);
});

test("validates control messages and reports undecodable frames", () => {
  const joined = { type: "joined", token: "token", playerId: "p1", images: ["media/map.png"] };
  expect(decode(joined)).toEqual(joined);
  expect(decode({ ...joined, images: [42] })).toEqual(invalid);
  expect(decode({ type: "hello", serverId: "instance" })).toEqual({ type: "hello", serverId: "instance" });
  expect(decode({ type: "hello" })).toEqual(invalid);
  expect(decode({ type: "unrecognized" })).toEqual(invalid);
  expect(decode(null)).toEqual(invalid);
  expect(decodeServerMessage('{"type":"player.patch","ops":')).toEqual(invalid);
  expect(decodeServerMessage(new Uint8Array([123, 125]))).toEqual(invalid);
});
