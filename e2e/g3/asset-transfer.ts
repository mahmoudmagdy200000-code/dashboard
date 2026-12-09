import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { pngProof } from '../src/acceptance/finance';
import { expectLogin, loginMobile, logoutMobile, type MobileSession } from '../src/api/auth';
import { ok } from '../src/api/shiftCycle';
import { env } from '../src/env';
import { isolatedOrigins } from './isolated-session';

export async function moveReceivedAsset(sender: MobileSession, code: string, name: string, typeId: string, companionCode: string) {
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
    expect(registered).toHaveLength(2);
    const asset = registered.find((row: { code: string }) => row.code === code);
    const companion = registered.find((row: { code: string }) => row.code === companionCode);
    expect(asset).toMatchObject({ code, value: '123.45' });
    expect(companion).toMatchObject({ code: companionCode, value: '25' });
    const assetId = asset.id;
    expect(await find(receiver)).toEqual([]);
    const requestId = ok(await sender.api.call('POST', base + 'requests/transfer-disposal', { multipart: {
      type: 'transfer_to_branch', branchId: destination, 'assets[0][assetId]': assetId,
      'assets[0][transferReason]': 'Synthetic approved transfer', 'assets[0][documentationPhotos]': pngProof,
      'assets[1][assetId]': companion.id, 'assets[1][transferReason]': 'Synthetic companion item',
      'assets[1][documentationPhotos]': pngProof,
    } }), 'request asset transfer', 201).body.data.id;
    const path = base + 'requests/transfers/';
    const list = ok(await sender.api.get(path.slice(0, -1)), 'read transfer items').body.data.data;
    const requested = list.filter((row: { request_id: string }) => row.request_id === requestId);
    expect(requested).toHaveLength(2);
    const item = requested.find((row: { asset_name: string }) => row.asset_name === name);
    const outstanding = requested.find((row: { asset_name: string }) => row.asset_name === 'Companion to ' + name);
    expect(item?.id).toBeTruthy();
    expect(outstanding?.id).toBeTruthy();
    const itemId = item.id;
    const zone = ok(await receiver.api.post(base + 'zones', { name: 'Synthetic destination for ' + code }), 'destination zone', 201).body.data.id;
    const receive = () => receiver.api.call('POST', base + 'receive-assets/confirm', { multipart: {
      type: 'from_branch', 'items[0][assetId]': itemId, 'items[0][assignedZoneId]': zone,
      'items[0][assetTypeId]': typeId, 'items[0][assetCount]': 1, 'items[0][excellentCount]': 1,
      'items[0][needAttentionCount]': 0, 'items[0][problemCount]': 0, 'items[0][image]': pngProof,
    } });
    expect((await receive()).status).toBe(409);
    ok(await sender.api.post(path + requestId + '/approve', {}, true), 'sender approves transfer');
    for (const id of [itemId, outstanding.id]) {
      ok(await receiver.api.post(path + 'items/' + id + '/approve', {}, true), 'destination approves item');
      ok(await owner.api.post('brand-owner/fixed-assets/requests/transfer/' + id + '/approve', {}, true), 'owner approves custody handoff');
    }
    expect(await find(receiver)).toEqual([]);
    const received = ok(await receive(), 'destination physically accepts item', 201).body.data.received;
    expect(received).toEqual([expect.objectContaining({ assetId: itemId, received_count: 1 })]);
    expect((await receive()).status).toBe(409);
    expect(await find(sender)).toEqual([expect.objectContaining({ id: companion.id, code: companionCode, value: '25' })]);
    expect(await find(receiver)).toEqual([expect.objectContaining({ id: assetId, code, value: '123.45' })]);
    const awaiting = ok(await receiver.api.get(base + 'receive-assets'), 'unreceived companion remains pending').body.data.data;
    expect(awaiting).toContainEqual(expect.objectContaining({ id: outstanding.id, assetCode: companionCode }));
    const history = ok(await receiver.api.get(base + 'assets/' + assetId + '/history'), 'destination audit history').body.data.data;
    expect(history.transfers.transfers).toEqual([expect.objectContaining({ id: itemId, actorId: receiver.user.id })]);

    const report = async (kind: 'damage' | 'loss', prior?: string) =>
      ok(await receiver.api.call('POST', base + 'requests/modifications', { multipart: {
        asset_id: assetId, new_status: 'problem', reason: 'Synthetic post-transfer ' + kind,
        'done_actions[0]': 'initial_check', next_action: 'halt', approval_request_owner_note: 'Review synthetic asset evidence',
        incident_kind: kind, attachment: pngProof, ...(prior ? { incident_previous_id: prior } : {}),
      } }), 'record ' + kind + ' at the receiving branch', 201).body.data;
    const damage = await report('damage');
    expect(damage.incident_id).toBeTruthy();
    const decided = ok(await owner.api.post('brand-owner/fixed-assets/requests/modification/' + damage.id + '/incident-decision', {
      decision: 'close_without_charge', reason: 'Synthetic inspection did not substantiate personal responsibility',
    }, true), 'owner closes the damage incident').body.data;
    expect(decided).toMatchObject({ id: damage.incident_id, kind: 'damage', decision: 'close_without_charge', original_value_halalas: 12345 });
    const loss = await report('loss', damage.incident_id);
    expect(loss.incident_id).not.toBe(damage.incident_id);
    const lossDecision = ok(await owner.api.post('brand-owner/fixed-assets/requests/modification/' + loss.id + '/incident-decision', {
      decision: 'close_without_charge', reason: 'Synthetic investigation found no substantiated personal liability',
    }, true), 'owner resolves the loss incident').body.data;
    expect(lossDecision).toMatchObject({ id: loss.incident_id, kind: 'loss', decision: 'close_without_charge', original_value_halalas: 12345 });
    const incidents = ok(await receiver.api.get(base + 'assets/' + assetId + '/incidents'), 'read loss and damage history').body.data;
    expect(incidents).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: damage.incident_id, kind: 'damage', decision: 'close_without_charge' }),
      expect.objectContaining({ id: loss.incident_id, kind: 'loss', decision: 'close_without_charge' }),
    ]));
    return { assetId, requestId, itemId, destination, receiptId: received[0].session_id,
      outstandingItemId: outstanding.id, companionAssetId: companion.id, receiverId: receiver.user.id, ownerId: owner.user.id,
      damageIncidentId: damage.incident_id, lossIncidentId: loss.incident_id };
  } finally {
    await logoutMobile(owner, 'brand-owner');
    await logoutMobile(receiver, 'branch-manager');
  }
}
