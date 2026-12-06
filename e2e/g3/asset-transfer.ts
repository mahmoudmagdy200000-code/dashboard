import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { pngProof } from '../src/acceptance/finance';
import { expectLogin, loginMobile, logoutMobile, type MobileSession } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { env } from '../src/env';
import { isolatedOrigins } from './isolated-session';

export async function moveReceivedAsset(sender: MobileSession, code: string, name: string, typeId: string) {
  const { api, password } = isolatedOrigins();
  const { purchasingBranchBId: destination } = JSON.parse(readFileSync(process.env.ASSAB_E2E_FIXTURE_MANIFEST!, 'utf8'));
  const mobile = async (surface: 'branch-manager' | 'brand-owner', account: string) =>
    expectLogin(account, await loginMobile(api, surface, env.namespace + '.' + account + '@fixture.invalid', password));
  const receiver = await mobile('branch-manager', 'purchasing-branch-b');
  let owner: MobileSession | undefined;
  try {
    owner = await mobile('brand-owner', 'purchasing-owner');
    const base = 'branch-manager/fixed-assets/';
    const find = async (actor: MobileSession) => ok(await actor.api.get(base + 'assets', { search: name }), 'search branch asset').body.data.data;
    const registered = await find(sender);
    expect(registered).toEqual([expect.objectContaining({ code, value: '123.45' })]);
    const assetId = registered[0].id;
    expect(await find(receiver)).toEqual([]);
    const requestId = ok(await sender.api.call('POST', base + 'requests/transfer-disposal', { multipart: {
      type: 'transfer_to_branch', branchId: destination, 'assets[0][assetId]': assetId,
      'assets[0][transferReason]': 'Synthetic approved transfer', 'assets[0][documentationPhotos]': pngProof,
    } }), 'request asset transfer', 201).body.data.id;
    const path = base + 'requests/transfers/';
    const list = ok(await sender.api.get(path.slice(0, -1)), 'read transfer items').body.data.data;
    const item = list.find((row: { request_id: string; asset_name: string }) => row.request_id === requestId && row.asset_name === name);
    expect(item?.id).toBeTruthy();
    const itemId = item.id;
    const zone = ok(await receiver.api.post(base + 'zones', { name: 'Synthetic destination for ' + code }), 'destination zone', 201).body.data.id;
    const receive = () => receiver.api.call('POST', base + 'receive-assets/confirm', { multipart: {
      type: 'from_branch', 'items[0][assetId]': itemId, 'items[0][assignedZoneId]': zone,
      'items[0][assetTypeId]': typeId, 'items[0][assetCount]': 1, 'items[0][excellentCount]': 1,
      'items[0][needAttentionCount]': 0, 'items[0][problemCount]': 0, 'items[0][image]': pngProof,
    } });
    expect((await receive()).status).toBe(409);
    ok(await sender.api.post(path + requestId + '/approve', {}, true), 'sender approves transfer');
    ok(await receiver.api.post(path + 'items/' + itemId + '/approve', {}, true), 'destination approves item');
    ok(await owner.api.post('brand-owner/fixed-assets/requests/transfer/' + itemId + '/approve', {}, true), 'owner approves custody handoff');
    expect(await find(receiver)).toEqual([]);
    const received = ok(await receive(), 'destination physically accepts item', 201).body.data.received;
    expect(received).toEqual([expect.objectContaining({ assetId: itemId, received_count: 1 })]);
    expect((await receive()).status).toBe(409);
    expect(await find(sender)).toEqual([]);
    expect(await find(receiver)).toEqual([expect.objectContaining({ id: assetId, code, value: '123.45' })]);
    const history = ok(await receiver.api.get(base + 'assets/' + assetId + '/history'), 'destination audit history').body.data.data;
    expect(history.transfers.transfers).toEqual([expect.objectContaining({ id: itemId, actorId: receiver.user.id })]);

    const incident = ok(await receiver.api.call('POST', base + 'requests/modifications', { multipart: {
      asset_id: assetId, new_status: 'problem', reason: 'Synthetic post-transfer damage',
      'done_actions[0]': 'initial_check', next_action: 'halt', approval_request_owner_note: 'Review synthetic receipt damage',
      incident_kind: 'damage', attachment: pngProof,
    } }), 'record damage at the receiving branch', 201).body.data;
    expect(incident.incident_id).toBeTruthy();
    const incidents = ok(await receiver.api.get(base + 'assets/' + assetId + '/incidents'), 'read damage history').body.data;
    expect(JSON.stringify(incidents)).toContain(incident.incident_id);
    return { assetId, requestId, itemId, destination, receiptId: received[0].session_id,
      receiverId: receiver.user.id, ownerId: owner.user.id, incidentId: incident.incident_id };
  } finally {
    await logoutMobile(owner, 'brand-owner');
    await logoutMobile(receiver, 'branch-manager');
  }
}
