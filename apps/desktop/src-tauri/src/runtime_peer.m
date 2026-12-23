// Only the same signed build at the same location can attach to a Dev runtime.
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#include <sys/un.h>
#include <sys/socket.h>
#include <libproc.h>

static NSData *identity(SecCodeRef code) {
    CFDictionaryRef info = NULL;
    if (SecCodeCheckValidity(code, kSecCSDefaultFlags, NULL) != errSecSuccess ||
        SecCodeCopySigningInformation(code, kSecCSSigningInformation, &info) != errSecSuccess)
        return nil;
    NSDictionary *values = CFBridgingRelease(info);
    return values[(__bridge NSString *)kSecCodeInfoUnique];
}

int uuli_runtime_peer(int fd) {
    @autoreleasepool {
        audit_token_t token;
        socklen_t size = sizeof(token);
        uid_t uid;
        gid_t gid;
        if (getpeereid(fd, &uid, &gid) || uid != geteuid() ||
            getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) || size != sizeof(token))
            return 0;
        char here[PROC_PIDPATHINFO_MAXSIZE], there[PROC_PIDPATHINFO_MAXSIZE];
        pid_t pid = 0;
        size = sizeof(pid);
        if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) || size != sizeof(pid) ||
            proc_pidpath(getpid(), here, sizeof(here)) <= 0 ||
            proc_pidpath(pid, there, sizeof(there)) <= 0 || strcmp(here, there)) return 0;
        NSDictionary *attributes = @{(__bridge NSString *)kSecGuestAttributeAudit:
            [NSData dataWithBytes:&token length:sizeof(token)]};
        SecCodeRef other = NULL, me = NULL;
        if (SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attributes,
                kSecCSDefaultFlags, &other) != errSecSuccess) return 0;
        BOOL match = NO;
        if (SecCodeCopySelf(kSecCSDefaultFlags, &me) == errSecSuccess) {
            match = [identity(me) isEqualToData:identity(other)];
            CFRelease(me);
        }
        CFRelease(other);
        return match;
    }
}

// Only the Developer ID Application certificate for this release's team.
int uuli_telemetry_verified(const char *team) {
    @autoreleasepool {
        NSString *rule = [NSString stringWithFormat:
            @"anchor apple generic and certificate leaf[subject.OU] = \"%s\" and "
             "certificate leaf[field.1.2.840.113635.100.6.1.13] exists", team];
        SecCodeRef code = NULL;
        SecRequirementRef requirement = NULL;
        BOOL ok = SecCodeCopySelf(kSecCSDefaultFlags, &code) == errSecSuccess &&
            SecRequirementCreateWithString((__bridge CFStringRef)rule, kSecCSDefaultFlags,
                                           &requirement) == errSecSuccess &&
            SecCodeCheckValidity(code, kSecCSDefaultFlags, requirement) == errSecSuccess;
        if (requirement) CFRelease(requirement);
        if (code) CFRelease(code);
        return ok ? 1 : 0;
    }
}
