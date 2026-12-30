import { createPrivateKey } from "node:crypto";

// Par EC autossinado gerado exclusivamente para este teste, válido de 2026 a 2036.
export const nationalNfseTlsCredential = {
  available: true,
  keyPem: createPrivateKey({
    key: Buffer.from(
      "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgZhtwvCG3LYJU38XR" +
      "SikuhproOA/5oW8k1hs6NmB0MIOhRANCAARvvkwOu+zbyv0HP7VEWZESnXqO5Qba" +
      "o0GzOP3IjSYH2/5glj7wLil4at1X50EDwmPW9tPrXx0pYmP05zoe2Kc9",
      "base64",
    ),
    format: "der",
    type: "pkcs8",
  }).export({ format: "pem", type: "pkcs8" }).toString(),
  certPem: `-----BEGIN CERTIFICATE-----
MIIBmjCCAUGgAwIBAgIUVKiv+lo8xdI6xI2lcZnlqsjnK4gwCgYIKoZIzj0EAwIw
IzEhMB8GA1UEAwwYU3ludGhldGljIE5GUy1lIFRMUyB0ZXN0MB4XDTI2MTIyODAz
MzUxN1oXDTM2MTIyNTAzMzUxN1owIzEhMB8GA1UEAwwYU3ludGhldGljIE5GUy1l
IFRMUyB0ZXN0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEb75MDrvs28r9Bz+1
RFmREp16juUG2qNBszj9yI0mB9v+YJY+8C4peGrdV+dBA8Jj1vbT618dKWJj9Oc6
HtinPaNTMFEwHQYDVR0OBBYEFNmy0wSHuuvgBJkbRifmFPNJoYrPMB8GA1UdIwQY
MBaAFNmy0wSHuuvgBJkbRifmFPNJoYrPMA8GA1UdEwEB/wQFMAMBAf8wCgYIKoZI
zj0EAwIDRwAwRAIgYQtUnapkE7LKh22++VRsD9hOLDfpzElABFnZ64hJ7j8CIAXJ
UW7njcHYsxuQYVNnW8jB26wudAtbMAO3yxJJciU6
-----END CERTIFICATE-----`,
};
