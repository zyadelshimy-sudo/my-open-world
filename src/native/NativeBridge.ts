import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { StatusBar } from '@capacitor/status-bar';

const IMPACT_LIGHT = { style: ImpactStyle.Light } as const;
const IMPACT_MEDIUM = { style: ImpactStyle.Medium } as const;
const IMPACT_HEAVY = { style: ImpactStyle.Heavy } as const;
const NOTIFY_SUCCESS = { type: NotificationType.Success } as const;

/**
 * Thin native platform bridge guarded by `Capacitor.isNativePlatform()`.
 * All methods are zero-allocation no-ops on web/GitHub Pages so desktop & mobile
 * web builds run identically with zero overhead.
 */
class NativeBridge {
  public readonly isNative: boolean = Capacitor.isNativePlatform();
  private hapticsEnabled = true;
  private backListenerRegistered = false;

  public init(): void {
    if (!this.isNative) return;
    void StatusBar.setOverlaysWebView({ overlay: true }).catch(() => {});
    void StatusBar.hide().catch(() => {});
  }

  public setHapticsEnabled(enabled: boolean): void {
    this.hapticsEnabled = enabled;
  }

  public isHapticsEnabled(): boolean {
    return this.hapticsEnabled;
  }

  /** Subtle impact for Jump, Dash & light melee strikes. */
  public hapticLight(): void {
    if (!this.isNative || !this.hapticsEnabled) return;
    void Haptics.impact(IMPACT_LIGHT).catch(() => {});
  }

  /** Medium impact for landing, combo finishers & updraft entry. */
  public hapticMedium(): void {
    if (!this.isNative || !this.hapticsEnabled) return;
    void Haptics.impact(IMPACT_MEDIUM).catch(() => {});
  }

  /** Strong impact for taking damage & enemy slams. */
  public hapticHeavy(): void {
    if (!this.isNative || !this.hapticsEnabled) return;
    void Haptics.impact(IMPACT_HEAVY).catch(() => {});
  }

  /** Success notification for Wind Shard pickup & quest completion. */
  public hapticSuccess(): void {
    if (!this.isNative || !this.hapticsEnabled) return;
    void Haptics.notification(NOTIFY_SUCCESS).catch(() => {});
  }

  /** Intercepts Android hardware back button to dismiss modals or toggle Pause menu. */
  public registerBackButton(onBack: () => void): void {
    if (!this.isNative || this.backListenerRegistered) return;
    this.backListenerRegistered = true;
    void App.addListener('backButton', () => {
      onBack();
    });
  }

  private appStateListenerRegistered = false;

  /** Fires on native Android app background/foreground transitions (no-op on web). */
  public registerAppStateChange(onChange: (isActive: boolean) => void): void {
    if (!this.isNative || this.appStateListenerRegistered) return;
    this.appStateListenerRegistered = true;
    void App.addListener('appStateChange', (state) => {
      onChange(Boolean(state.isActive));
    });
  }

  /** Cleanly exits the Android app (no-op on web). */
  public exitApp(): boolean {
    if (!this.isNative) return false;
    void App.exitApp();
    return true;
  }
}

export const nativeBridge = new NativeBridge();
