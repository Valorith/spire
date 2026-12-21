import axios from "axios";
import UserContext from "@/app/user/UserContext";
import Debug from "@/app/debug/debug";
import {ROUTE} from "@/routes";


const PUBLIC_SPIRE = "https://spire.eqemu.dev/api/v1";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, "");

const normalizeDevBackendBaseUrl = (value: string) => {
  const trimmed = trimTrailingSlash(value);
  if (process.env.NODE_ENV === "production") {
    return trimmed;
  }

  try {
    const backendUrl = new URL(trimmed, window.location.origin);
    if (
      LOOPBACK_HOSTS.has(backendUrl.hostname) &&
      !LOOPBACK_HOSTS.has(window.location.hostname)
    ) {
      backendUrl.hostname = window.location.hostname;
      return trimTrailingSlash(backendUrl.toString());
    }
  } catch {
    return trimmed;
  }

  return trimmed;
};

export class SpireApi {
  static getBasePath() {
    return normalizeDevBackendBaseUrl(
      process.env.VUE_APP_BACKEND_BASE_URL && process.env.NODE_ENV !== 'production' ?
        process.env.VUE_APP_BACKEND_BASE_URL :
        window.location.origin
    )
  }

  static getPublicWithLocalFallbacks(): Array<any> {
    return [
      PUBLIC_SPIRE,
      this.getBasePath() + "/api/v1",
    ]
  }

  static getBaseV1Path() {
    return this.getBasePath() + "/api/v1"
  }

  static getAxiosConfig() {
    let spireAxiosConfig = <any>{
      baseURL: this.getBaseV1Path()
    }

    if (UserContext.getAccessToken() !== "") {
      spireAxiosConfig.headers = {'Authorization': 'Bearer ' + UserContext.getAccessToken()}
    }

    return spireAxiosConfig
  }

  static getAccessTokenQueryString() {
    const token = this.getAccessToken()
    return token !== '' ? {'jwt': token} : {}
  }

  private static getAccessToken() {
    return UserContext.getAccessToken()
  }

  static cfg() {
    return [
      this.getOpenApiConfig(),
      this.getBaseV1Path(),
      spireAxios
    ]
  }

  private static getOpenApiConfig() {
    let openApiConfig      = <any>{baseOptions: SpireApi.getAxiosConfig()}
    openApiConfig.basePath = this.getBaseV1Path()

    return openApiConfig
  }

  static newAxiosWithConfig(options: { redirectOnUnauthorized?: boolean } = {}) {
    // @ts-ignore
    let client = axios.create(this.getAxiosConfig())

    client.interceptors.request.use(x => {
      // @ts-ignore
      x.meta                  = x.meta || {}
      // @ts-ignore
      x.meta.requestStartedAt = Date.now()

      // ${x.baseURL}
      Debug.log(`[Request Start] [${x.url}]`)

      return x
    })

    client.interceptors.response.use(response => {
      return response;
    }, error => {

      // Network failures have no HTTP response. Preserve the original error
      // so callers can show a useful retry message.
      if (!error.response) {
        return Promise.reject(error);
      }

      // Some routes still use the legacy 422 JWT envelope. A response from
      // a previous session must not sign out a user who has signed in again.
      const detail = error.response.data?.error
      if (options.redirectOnUnauthorized !== false && (error.response.status === 401 || (typeof detail === "string" && detail.includes("invalid or expired jwt")))) {
        const headers = error.config?.headers
        const sent = headers?.Authorization ?? headers?.authorization
        const current = UserContext.getAccessToken()
        if (current ? sent === "Bearer " + current : !sent) {
          UserContext.deleteAccessToken()
          UserContext.reset()
          SpireApi.reloadAxios()
          // The popup may be replacing an old session with a fresh one.
          if (window.location.pathname !== ROUTE.LOGIN && window.location.pathname !== "/fe-auth-callback") {
            window.location.href = ROUTE.LOGIN
          }
        }
      }

      // A dirty editor may prevent navigation. Preserve the actual rejection
      // so a refused GM command never looks like a lost acknowledgement.
      return Promise.reject(error);
    });

    client.interceptors.response.use(x => {
      // @ts-ignore
      Debug.log(`[Request End] [${(Date.now() - x.config.meta.requestStartedAt)} ms] [${x.config.url}]`)
      // Debug.log('Response:', JSON.stringify(response, null, 2))
      return x
    })

    return client
  }

  static v1() {
    return spireAxios
  }

  static reloadAxios() {
    spireAxios = SpireApi.newAxiosWithConfig()
  }
}

// singleton - we don't want to create a new instance every single time
// helpers are invoked
let spireAxios = SpireApi.newAxiosWithConfig()
