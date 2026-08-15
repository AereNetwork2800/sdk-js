// SessionKeyClient — dependency-free EIP-1193 client for AereSessionKeyValidator
// (ERC-7579 module type 1). Registers scoped session keys, builds session-signed
// userOps (0x01-routed), and checks scope locally before submission.
//
// Registration model (from the contract): all mutating functions key state by
// msg.sender = the smart account, so a session is created either
//   (a) at install time: installModule(1, validator, installInitData(scope)), or
//   (b) after install: account.execute(validator, 0, encodeEnableSession(scope)).
// initiate/enable/revoke/permission calls therefore travel THROUGH the account.

import {
  SEL, encAddr, encUint, encBytes4, encodeSessionScope, decodeBool, decodeUint,
} from './abi.js';
import { clean } from './hash.js';
import { routeValidatorSignature } from './ModularAccountClient.js';
import type { ModularAccountClient } from './ModularAccountClient.js';
import {
  SELECTOR_NATIVE_TRANSFER,
  type Eip1193Provider, type PackedUserOp, type SessionScope, type SessionInfo,
  type UserOpSigner, type GasParams,
} from './types.js';

function scopeArrays(scope: SessionScope): { targets: string[]; selectors: string[] } {
  return {
    targets: scope.permissions.map((p) => p.target),
    selectors: scope.permissions.map((p) => p.selector),
  };
}

export interface ScopeCheck { ok: boolean; reason?: string; }

export class SessionKeyClient {
  readonly provider: Eip1193Provider;
  readonly validator: string;

  constructor(provider: Eip1193Provider, validator: string) {
    this.provider = provider;
    this.validator = validator;
  }

  // ---- Encoders -------------------------------------------------------------

  /** installModule(1, validator, initData) payload that pre-arms `scope`. */
  encodeInstallInitData(scope: SessionScope): string {
    const { targets, selectors } = scopeArrays(scope);
    return '0x' + encodeSessionScope(
      scope.key, scope.validAfter, scope.validUntil, scope.maxValuePerOp, targets, selectors,
    );
  }

  /** validator.enableSession(...) calldata (wrap in account.execute or a userOp). */
  encodeEnableSession(scope: SessionScope): string {
    const { targets, selectors } = scopeArrays(scope);
    return SEL.enableSession + encodeSessionScope(
      scope.key, scope.validAfter, scope.validUntil, scope.maxValuePerOp, targets, selectors,
    );
  }

  encodeRevokeSession(key: string): string {
    return SEL.revokeSession + encAddr(key);
  }
  encodeAddPermission(key: string, target: string, selector: string): string {
    return SEL.addPermission + encAddr(key) + encAddr(target) + encBytes4(selector);
  }
  encodeRemovePermission(key: string, target: string, selector: string): string {
    return SEL.removePermission + encAddr(key) + encAddr(target) + encBytes4(selector);
  }

  // ---- Reads ----------------------------------------------------------------

  /** sessions(account, key) -> (enabled, validAfter, validUntil, maxValuePerOp). */
  async getSession(account: string, key: string): Promise<SessionInfo> {
    const data = SEL.sessions + encAddr(account) + encAddr(key);
    const res = clean(await this.ethCall(data));
    return {
      enabled: decodeBool(res, 0),
      validAfter: Number(decodeUint(res, 1)),
      validUntil: Number(decodeUint(res, 2)),
      maxValuePerOp: decodeUint(res, 3),
    };
  }

  /** allowedCall(account, key, target, selector) -> bool. */
  async isCallAllowed(account: string, key: string, target: string, selector: string): Promise<boolean> {
    const data = SEL.allowedCall + encAddr(account) + encAddr(key) + encAddr(target) + encBytes4(selector);
    return decodeBool(await this.ethCall(data));
  }

  // ---- Local scope validation (mirror of the on-chain checks) --------------

  /**
   * Verify a single intended call against `scope` WITHOUT touching the chain.
   * Mirrors AereSessionKeyValidator._checkSingle + the account's time-window
   * enforcement. `nowSec` defaults to the wall clock.
   */
  checkCallLocally(
    scope: SessionScope,
    call: { target: string; value: bigint; data: string },
    nowSec: number = Math.floor(Date.now() / 1000),
  ): ScopeCheck {
    if (scope.validAfter !== 0 && nowSec < scope.validAfter) return { ok: false, reason: 'session not yet active' };
    if (scope.validUntil !== 0 && nowSec > scope.validUntil) return { ok: false, reason: 'session expired' };
    if (call.value > scope.maxValuePerOp) return { ok: false, reason: 'value exceeds maxValuePerOp' };
    const d = clean(call.data);
    let selector: string;
    if (d.length === 0) selector = clean(SELECTOR_NATIVE_TRANSFER);
    else if (d.length >= 8) selector = d.slice(0, 8);
    else return { ok: false, reason: '1-3 byte calldata is never in scope' };
    const t = clean(call.target).toLowerCase();
    const allowed = scope.permissions.some(
      (p) => clean(p.target).toLowerCase() === t && clean(p.selector).toLowerCase() === selector,
    );
    return allowed ? { ok: true } : { ok: false, reason: `(target, 0x${selector}) not in scope` };
  }

  // ---- Session userOp build + sign -----------------------------------------

  /**
   * Build an unsigned userOp whose callData is account.execute(target,value,data),
   * and (optionally) assert the call is in `scope` first. Returns the op plus its
   * hash. Sign it with signSessionUserOp(...).
   */
  async buildSessionUserOp(
    account: ModularAccountClient,
    sender: string,
    call: { target: string; value: bigint; data: string },
    opts: { scope?: SessionScope; gas?: GasParams; nonce?: bigint; assertScope?: boolean } = {},
  ): Promise<{ op: PackedUserOp; userOpHash: string }> {
    if (opts.assertScope !== false && opts.scope) {
      const chk = this.checkCallLocally(opts.scope, call);
      if (!chk.ok) throw new Error(`SessionKeyClient: out-of-scope call — ${chk.reason}`);
    }
    const callData = account.encodeExecute(call.target, call.value, call.data);
    const op = await account.buildUserOp({ sender, callData, gas: opts.gas, nonce: opts.nonce });
    return { op, userOpHash: account.userOpHash(op) };
  }

  /** 0x01 || validator || ECDSA(session key) over the personal-sign envelope. */
  buildSessionSignature(sessionSig65: string): string {
    return routeValidatorSignature(this.validator, sessionSig65);
  }

  /** Attach a session-key signature to an op (signer signs op's userOpHash). */
  async signSessionUserOp(
    account: ModularAccountClient, op: PackedUserOp, sessionSigner: UserOpSigner,
  ): Promise<PackedUserOp> {
    const sig = await sessionSigner(account.userOpHash(op));
    return { ...op, signature: this.buildSessionSignature(sig) };
  }

  private async ethCall(data: string): Promise<string> {
    const r = await this.provider.request({ method: 'eth_call', params: [{ to: this.validator, data }, 'latest'] });
    if (typeof r !== 'string') throw new Error('SessionKeyClient: bad eth_call result');
    return r;
  }
}
