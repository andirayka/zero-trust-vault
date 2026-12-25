import { requireNativeModule } from 'expo';
import type { NativeModule } from 'expo';

export type KeyInfo = {
  securityLevel: 'strongbox' | 'trusted_environment' | 'software' | 'unknown_secure' | 'unknown';
  authRequired: boolean;
  exportable: boolean;
};

declare class VaultNative extends NativeModule<{ onBackgroundTimeout: () => void }> {
  /** Android SecureRandom. */
  randomBytes(count: number): Uint8Array;
  randomInfo(): { algorithm: string; provider: string; served: number };
  /** True when a strong biometric or a screen lock is set up. */
  canAuthenticate(): boolean;
  hasSecret(): boolean;
  /** Makes a new Keystore key, asks the person, and stores the encrypted secret. */
  saveSecret(secret: Uint8Array, title: string): Promise<void>;
  /** Asks the person and returns the secret. Rejects with ERR_CANCELLED, ERR_AUTH or ERR_KEY_LOST. */
  loadSecret(title: string): Promise<Uint8Array>;
  keyInfo(): KeyInfo | null;
  readState(): Promise<string | null>;
  writeState(text: string): Promise<void>;
  eraseAll(): Promise<void>;
  /** FLAG_SECURE: no screenshots, no recording, no preview in the recent apps list. */
  setScreenSecure(secure: boolean): Promise<void>;
  /** Copies text marked as sensitive, and clears the clipboard later. */
  copySecret(text: string, clearAfterMs: number): Promise<void>;
}

export default requireNativeModule<VaultNative>('VaultNative');
