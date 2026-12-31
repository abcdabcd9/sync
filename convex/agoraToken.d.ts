declare module "agora-token" {
  export const RtcRole: {
    PUBLISHER: number;
    SUBSCRIBER: number;
  };
  export class ChatTokenBuilder {
    static buildUserToken(
      appId: string,
      appCertificate: string,
      userUuid: string,
      expireSeconds: number,
    ): string;
    static buildAppToken(
      appId: string,
      appCertificate: string,
      expireSeconds: number,
    ): string;
  }
  export class RtcTokenBuilder {
    static buildTokenWithUid(
      appId: string,
      appCertificate: string,
      channelName: string,
      uid: number,
      role: number,
      tokenExpireSeconds: number,
      privilegeExpireSeconds?: number,
    ): string;
  }
}
