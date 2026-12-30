export const GET_OBSERVATORY_PATH = '/node/stats/get-observatory';
export const GET_OBSERVATORY_TIMEOUT_MS = 8_000;

export interface INodeObservatoryHealthPing {
    all: number;
    fail: number;
    averageNs: number;
    deviationNs: number;
    minNs: number;
    maxNs: number;
}

export interface INodeObservatoryOutbound {
    tag: string;
    alive: boolean;
    delayMs: number;
    lastSeenTime: number;
    lastTryTime: number;
    healthPing: null | INodeObservatoryHealthPing;
}

export interface INodeObservatorySnapshot {
    collectedAt: string;
    outbounds: INodeObservatoryOutbound[];
}

export type TNodeObservatoryErrorKind =
    | 'missing-endpoint'
    | 'timeout'
    | 'unreachable'
    | 'node-error';

export type TGetObservatoryResult =
    | {
          ok: true;
          collectedAt: string;
          outbounds: INodeObservatoryOutbound[];
      }
    | {
          ok: false;
          kind: TNodeObservatoryErrorKind;
          message: string;
      };
