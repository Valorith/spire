//   static DEBUG_MODE = "debug-mode";

import {SpireApi} from "../api/spire-api";
import VueRouter, {Route} from "vue-router";
import {ROUTE} from "@/routes";
import UserContext from "@/app/user/UserContext";

// these should be mirrored with env/app.go
const AppEnvTesting    = "testing"
const AppEnvLocal      = "local"
const AppEnvDev        = "dev"
const AppEnvDesktop    = "desktop"
const AppEnvStaging    = "staging"
const AppEnvProduction = "production"

export class AppEnv {
  static isSpireInitialized() {
    return this._is_spire_initialized;
  }

  static setIsSpireInitialized(value) {
    this._is_spire_initialized = value;
  }

  static getFeatures() {
    return this._features;
  }

  static setFeatures(value) {
    this._features = value;
  }

  static getSetting(name) {
    for (let s of this.getSettings()) {
      if (s.setting === name) {
        return s
      }
    }
  }

  static getSettingValue(name, fallback = "") {
    for (let s of this.getSettings()) {
      if (s.setting === name) {
        return s.value
      }
    }

    return fallback
  }

  static async setSetting(name, value) {
    const r = await SpireApi.v1().post(`spire/setting/${name}/value/${value}`)
    if (r.status === 200) {
      await this.reload() // reload settings into memory
    }
  }

  static getSettings() {
    return this._settings;
  }

  static setSettings(value) {
    this._settings = value;
  }

  static setOS(value) {
    this._os = value;
  }

  static getOS() {
    return this._os;
  }

  static getEnv() {
    return this._env;
  }

  static setEnv(value) {
    this._env = value;
  }

  static getVersion() {
    return this._version;
  }

  static setVersion(value) {
    this._version = value;
  }

  static isBetaRelease() {
    return this._is_beta_release === true;
  }

  static setIsBetaRelease(value) {
    this._is_beta_release = value === true;
  }

  static getReleaseRepository() {
    return this._release_repository;
  }

  static setReleaseRepository(value) {
    this._release_repository = value;
  }

  static getUpdateChannel() {
    return this._update_channel === "stable" ? "stable" : "beta";
  }

  static setUpdateChannel(value) {
    this._update_channel = value === "stable" ? "stable" : "beta";
  }

  static isHostedReadOnlyModeEnabled() {
    return this._is_hosted_read_only_mode_enabled === true
  }

  static setHostedReadOnlyModeEnabled(value) {
    this._is_hosted_read_only_mode_enabled = value;
  }

  static isAppLocal() {
    return this.getEnv() !== AppEnvProduction &&
      ([AppEnvLocal, AppEnvDesktop, AppEnvDev].includes(this.getEnv()))
  }

  static isAppProduction() {
    return this.getEnv() === AppEnvProduction
  }

  static isGithubAuthEnabled() {
    return this.getFeatures() ? this.getFeatures().github_auth_enabled && this.isAppProduction() : false
  }

  static isLocalAuthEnabled() {
    if (!this.getSettings()) {
      return false;
    }

    for (let s of this.getSettings()) {
      if (s.setting === "AUTH_ENABLED" && s.value === "true") {
        return true
      }
    }
    return false
  }

  private static _os;
  private static _env;
  private static _version;
  private static _is_beta_release;
  private static _release_repository;
  private static _update_channel;
  private static _features;
  private static _settings;
  private static _is_spire_initialized;
  private static _is_hosted_read_only_mode_enabled;
  private static startupRequest?: Promise<boolean>;

  static init(): Promise<boolean> {
    // The router and both app lifecycle hooks start together on a cold visit.
    // Share one read and one retry. Later settings reloads are independent.
    if (typeof this.getEnv() !== "undefined") return this.loadEnvironment()
    if (!this.startupRequest) {
      const read = () => this.loadEnvironment().catch(() => false)
      this.startupRequest = read()
        .then(loaded => loaded || read())
        .finally(() => { this.startupRequest = undefined })
    }
    return this.startupRequest
  }

  static async waitForStartup() {
    await this.startupRequest
  }

  private static async loadEnvironment() {
    const r = await SpireApi.v1().get("/app/env")
    if (r.data?.data?.env) {
      const data = r.data.data
      this.setOS(data.os)
      this.setEnv(data.env)
      this.setVersion(data.version)
      this.setIsBetaRelease(data.is_beta_release)
      this.setReleaseRepository(data.release_repository)
      this.setUpdateChannel(data.update_channel)
      this.setFeatures(data.features)
      this.setSettings(data.settings)
      this.setIsSpireInitialized(data.is_spire_initialized)
      this.setHostedReadOnlyModeEnabled(data.is_hosted_read_only_mode_enabled)

      // if a local install is not using auth but somehow the user still
      // has a JWT stored locally, let's purge it
      if (this.isAppLocal() && !this.isLocalAuthEnabled()) {
        UserContext.deleteAccessToken()
      }

      return true;
    }
    return false;
  }

  static async reload() {
    await this.init()
  }

  static routeCheckSpireInitialized(to: Route, router: VueRouter) {
    // An unavailable environment is not evidence that setup is required.
    if (AppEnv.isSpireInitialized() === false && to.fullPath !== ROUTE.SPIRE_INITIALIZE) {
      router.push(ROUTE.SPIRE_INITIALIZE).catch((e) => {
      })
    } else if (AppEnv.isSpireInitialized() && to.fullPath === ROUTE.SPIRE_INITIALIZE) {
      router.push(ROUTE.HOME).catch((e) => {
      })
    }
  }
}
