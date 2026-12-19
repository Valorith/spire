// import api from '@/app/core/api-client';

import {MeApi} from "@/app/api";
import {SpireApi} from "../api/spire-api";
import {Mutex} from "@/app/mutex";

const TOKEN_KEY = 'spire-web-access-token-' + location.host;

let mutex = new Mutex();

export default class UserContext {
  private static user: any          = {};
  private static loaded: boolean;
  private static loadedToken = "";
  private static permissions: any   = {};
  private static _is_admin: boolean = false;

  static isAdmin() {
    return this._is_admin
  }

  static setIsAdmin(value) {
    this._is_admin = value
  }

  /**
   * Get user data
   */
  static async getUser() {
    const unlock = await mutex.lock()
    try {
      const token = this.getAccessToken()
      if (this.loaded && token === this.loadedToken) return this.user

      // A different tab may have changed account since this page loaded.
      // Keep the identity, REST client and permissions on the same session.
      this.reset()
      SpireApi.reloadAxios()
      const result = await new MeApi(...SpireApi.cfg()).me()
      // The generated schema describes an array. The endpoint returns one user.
      const user: any = result.data
      if (token !== this.getAccessToken() || result.status !== 200 || !user || user.error) return null

      this.user = user
      this.loadedToken = token
      this.loaded = true
      this.setIsAdmin(!!user.is_admin)
      return this.user
    } catch {
      // The shared HTTP client handles expired credentials.
      return null
    } finally {
      unlock()
    }
  }

  /**
   * Reset user context
   */
  static reset() {
    this.user        = {};
    this.loaded      = false;
    this.loadedToken = "";
    this.permissions = {};
    this._is_admin   = false
  }

  /**
   * @param accessToken
   */
  static storeAccessToken(accessToken: string) {
    if (typeof (Storage) !== 'undefined') {
      localStorage.setItem(TOKEN_KEY, accessToken)
    }
  }

  /**
   * Get access token
   */
  static getAccessToken() {
    if (typeof (Storage) !== 'undefined') {
      const accessToken = localStorage.getItem(TOKEN_KEY) as string

      return (typeof accessToken === 'undefined' || accessToken === null ? '' : accessToken.toString().trim())
    }

    return ''
  }

  static deleteAccessToken() {
    if (typeof (Storage) !== 'undefined') {
      localStorage.removeItem(TOKEN_KEY)
    }
  }

  static getAccessTokenUserInfo() {
    let accessToken = this.getAccessToken()
    if (accessToken === '' || !accessToken.includes('.')) {
      return {}
    }

    const decodedToken = Buffer.from(accessToken.split('.')[1].trim(), 'base64').toString()

    return JSON.parse(decodedToken)
  }
}
