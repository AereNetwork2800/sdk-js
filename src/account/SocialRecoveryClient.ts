// SocialRecoveryClient — dependency-free EIP-1193 client for
// AereSocialRecoveryModule (ERC-7579 module type 2 / executor).
//
// Two audiences:
//   - The ACCOUNT OWNER manages config. install + addGuardian/removeGuardian/
//     setThreshold are keyed by msg.sender = the account, so they travel through
//     account.execute (or the module install path). Encoders are provided here;
//     wrap them with ModularAccountClient.encodeExecute / sendExecute.
//   - GUARDIANS (and the owner, for cancel) drive the recovery flow by calling
//     the module DIRECTLY. send* helpers below do exactly that.

import {
  SEL, encAddr, encUint, encodeRecoveryInit, decodeAddress, decodeUint, decodeBool,
  decodeAddressArray, word,
} from './abi.js';
import { clean } from './hash.js';
import { toChecksumAddress } from './ModularAccountClient.js';
import type { Eip1193Provider, ActiveRecovery } from './types.js';

/** 48-hour recovery timelock (AereSocialRecoveryModule.RECOVERY_DELAY). */
export const RECOVERY_DELAY_SECONDS = 48 * 3600;

export class SocialRecoveryClient {
  readonly provider: Eip1193Provider;
  readonly module: string;

  constructor(provider: Eip1193Provider, module: string) {
    this.provider = provider;
    this.module = module;
  }

  // ---- Owner-side config encoders (wrap via account.execute) ----------------

  /** installModule(2, module, initData) payload: guardians + M-of-N threshold. */
  encodeInstallInitData(guardians: string[], threshold: number | bigint): string {
    return '0x' + encodeRecoveryInit(guardians, threshold);
  }
  /** module.addGuardian(guardian) — call as account.execute(module, 0, this). */
  encodeAddGuardian(guardian: string): string {
    return SEL.addGuardian + encAddr(guardian);
  }
  encodeRemoveGuardian(guardian: string): string {
    return SEL.removeGuardian + encAddr(guardian);
  }
  encodeSetThreshold(threshold: number | bigint): string {
    return SEL.setThreshold + encUint(BigInt(threshold));
  }

  // ---- Recovery-flow encoders (called directly by guardians / owner) --------

  encodeInitiateRecovery(account: string, newOwner: string): string {
    return SEL.initiateRecovery + encAddr(account) + encAddr(newOwner);
  }
  encodeSupportRecovery(account: string): string {
    return SEL.supportRecovery + encAddr(account);
  }
  encodeExecuteRecovery(account: string): string {
    return SEL.executeRecovery + encAddr(account);
  }
  encodeCancelRecovery(account: string): string {
    return SEL.cancelRecovery + encAddr(account);
  }

  // ---- Direct sends (guardian / owner EOA; no writes during build phase) ----

  /** Guardian starts a recovery round proposing `newOwner`. */
  async sendInitiateRecovery(fromGuardian: string, account: string, newOwner: string): Promise<string> {
    return this.ethSend(fromGuardian, this.encodeInitiateRecovery(account, newOwner));
  }
  /** Another guardian approves the active round. */
  async sendSupportRecovery(fromGuardian: string, account: string): Promise<string> {
    return this.ethSend(fromGuardian, this.encodeSupportRecovery(account));
  }
  /** Any guardian executes once >= threshold approvals AND the 48h timelock pass. */
  async sendExecuteRecovery(fromGuardian: string, account: string): Promise<string> {
    return this.ethSend(fromGuardian, this.encodeExecuteRecovery(account));
  }
  /** Current owner (or the account) cancels a pending recovery. */
  async sendCancelRecovery(fromOwner: string, account: string): Promise<string> {
    return this.ethSend(fromOwner, this.encodeCancelRecovery(account));
  }

  // ---- Reads ----------------------------------------------------------------

  async guardiansOf(account: string): Promise<string[]> {
    const data = SEL.guardiansOf + encAddr(account);
    return decodeAddressArray(await this.ethCall(data)).map(toChecksumAddress);
  }
  async isGuardian(account: string, guardian: string): Promise<boolean> {
    const data = SEL.isGuardian + encAddr(account) + encAddr(guardian);
    return decodeBool(await this.ethCall(data));
  }
  async thresholdOf(account: string): Promise<bigint> {
    return decodeUint(await this.ethCall(SEL.thresholdOf + encAddr(account)));
  }
  async recoveryNonce(account: string): Promise<bigint> {
    return decodeUint(await this.ethCall(SEL.recoveryNonce + encAddr(account)));
  }
  async hasApproved(account: string, round: bigint, guardian: string): Promise<boolean> {
    const data = SEL.hasApproved + encAddr(account) + encUint(round) + encAddr(guardian);
    return decodeBool(await this.ethCall(data));
  }

  /**
   * activeRecovery(account) -> (address newOwner, uint64 executeAfter,
   *                             uint32 approvals, bool active).
   * When active, executeAfter is the earliest unix time executeRecovery succeeds.
   */
  async getActiveRecovery(account: string): Promise<ActiveRecovery> {
    const res = clean(await this.ethCall(SEL.activeRecovery + encAddr(account)));
    return {
      newOwner: toChecksumAddress(decodeAddress(res, 0)),
      executeAfter: Number(BigInt('0x' + word(res, 1))),
      approvals: Number(BigInt('0x' + word(res, 2))),
      active: decodeBool(res, 3),
    };
  }

  private async ethCall(data: string): Promise<string> {
    const r = await this.provider.request({ method: 'eth_call', params: [{ to: this.module, data }, 'latest'] });
    if (typeof r !== 'string') throw new Error('SocialRecoveryClient: bad eth_call result');
    return r;
  }
  private async ethSend(from: string, data: string): Promise<string> {
    return this.provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: this.module, data, value: '0x0' }],
    }) as Promise<string>;
  }
}
