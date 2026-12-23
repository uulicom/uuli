// Verify the embedded signature and pin the leaf from the same trust operation.
// No UI or certificate downloads during startup.
#include <windows.h>
#include <wincrypt.h>
#include <wintrust.h>
#include <softpub.h>
#include <string.h>

int uuli_telemetry_verified(const unsigned char *expected) {
    WCHAR path[32768];
    DWORD length = GetModuleFileNameW(NULL, path, ARRAYSIZE(path));
    if (!length || length >= ARRAYSIZE(path)) return 0;
    WINTRUST_FILE_INFO file = {0};
    file.cbStruct = sizeof(file);
    file.pcwszFilePath = path;
    WINTRUST_DATA trust = {0};
    trust.cbStruct = sizeof(trust);
    trust.dwUIChoice = WTD_UI_NONE;
    trust.dwUnionChoice = WTD_CHOICE_FILE;
    trust.pFile = &file;
    trust.dwStateAction = WTD_STATEACTION_VERIFY;
    trust.dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL;
    GUID policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    HWND no_ui = (HWND)INVALID_HANDLE_VALUE;
    int verified = 0;
    if (WinVerifyTrust(no_ui, &policy, &trust) == ERROR_SUCCESS && trust.hWVTStateData) {
        CRYPT_PROVIDER_DATA *data = WTHelperProvDataFromStateData(trust.hWVTStateData);
        CRYPT_PROVIDER_SGNR *signer = data ? WTHelperGetProvSignerFromChain(data, 0, FALSE, 0) : NULL;
        if (signer && signer->csCertChain && signer->pasCertChain && signer->pasCertChain[0].pCert) {
            BYTE digest[32];
            DWORD size = sizeof(digest);
            verified = CertGetCertificateContextProperty(signer->pasCertChain[0].pCert,
                CERT_SHA256_HASH_PROP_ID, digest, &size) && size == sizeof(digest) &&
                memcmp(digest, expected, sizeof(digest)) == 0;
        }
    }
    trust.dwStateAction = WTD_STATEACTION_CLOSE;
    WinVerifyTrust(no_ui, &policy, &trust);
    return verified;
}
