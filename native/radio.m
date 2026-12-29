// A single CoreWLAN read per launch. Location access is requested only by
// the permission command. No CLLocation objects or location updates are used.
#import <AppKit/AppKit.h>
#import <CoreLocation/CoreLocation.h>
#import <CoreWLAN/CoreWLAN.h>
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <net/route.h>
#include <sys/sysctl.h>

@interface RadioAuthorisation : NSObject <CLLocationManagerDelegate>
@property(nonatomic) BOOL ready;
@end

@implementation RadioAuthorisation
- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
    self.ready = YES;
}
@end

static NSString *permission(BOOL request) {
    // A new helper can see NotDetermined until Core Location has delivered
    // the app's existing authorisation on the main run loop.
    if (![CLLocationManager locationServicesEnabled]) return @"disabled";
    RadioAuthorisation *observer = [RadioAuthorisation new];
    CLLocationManager *manager = [CLLocationManager new];
    manager.delegate = observer;
    NSDate *initial = [NSDate dateWithTimeIntervalSinceNow:1.5];
    while (!observer.ready && manager.authorizationStatus == kCLAuthorizationStatusNotDetermined &&
           initial.timeIntervalSinceNow > 0) {
        [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    }
    if (request && manager.authorizationStatus == kCLAuthorizationStatusNotDetermined) {
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 140000
        if (@available(macOS 14, *)) [NSApp activate];
        else
#endif
            [NSApp activateIgnoringOtherApps:YES];
        // Foreground activation can complete on the next run-loop turn.
        NSDate *activation = [NSDate dateWithTimeIntervalSinceNow:2];
        while (!NSApp.isActive && activation.timeIntervalSinceNow > 0) {
            [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
        }
        [manager requestWhenInUseAuthorization];
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:60];
        while (manager.authorizationStatus == kCLAuthorizationStatusNotDetermined &&
               deadline.timeIntervalSinceNow > 0) {
            [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
        }
    }
    switch (manager.authorizationStatus) {
        case kCLAuthorizationStatusAuthorized: return @"authorised";
        case kCLAuthorizationStatusDenied: return @"denied";
        case kCLAuthorizationStatusRestricted: return @"restricted";
        default: return @"not determined";
    }
}

static NSString *hex(NSData *data) {
    if (data == nil) return nil;
    const unsigned char *bytes = data.bytes;
    NSMutableString *s = [NSMutableString stringWithCapacity:data.length * 2];
    for (NSUInteger i = 0; i < data.length; i++) [s appendFormat:@"%02x", bytes[i]];
    return s;
}

static void addChannel(NSMutableDictionary *row, CWChannel *channel) {
    if (!channel) return;
    NSDictionary *bands = @{@(kCWChannelBand2GHz): @"2.4", @(kCWChannelBand5GHz): @"5",
                            @(kCWChannelBand6GHz): @"6"};
    NSDictionary *widths = @{@(kCWChannelWidth20MHz): @20, @(kCWChannelWidth40MHz): @40,
                             @(kCWChannelWidth80MHz): @80, @(kCWChannelWidth160MHz): @160};
    row[@"band"] = bands[@(channel.channelBand)];
    row[@"width"] = widths[@(channel.channelWidth)];
    if (channel.channelNumber > 0) row[@"channel"] = @(channel.channelNumber);
}

// CoreWLAN uses zero when a reading is unavailable.
static void addSignal(NSMutableDictionary *row, NSInteger rssi, NSInteger noise) {
    if (rssi < 0) row[@"rssi"] = @(rssi);
    if (noise < 0) row[@"noise"] = @(noise);
    if (noise < 0 && rssi < 0) row[@"snr"] = @(rssi - noise);
}

static void addCounters(NSMutableDictionary *row, NSString *name) {
    if (!name.length) return;
    const char *device = name.UTF8String;
    struct ifaddrs *interfaces = NULL;
    if (getifaddrs(&interfaces) == 0) {
        for (struct ifaddrs *i = interfaces; i; i = i->ifa_next) {
            if (i->ifa_addr && i->ifa_addr->sa_family == AF_INET && !strcmp(i->ifa_name, device)) {
                struct sockaddr_in *addr = (struct sockaddr_in *)i->ifa_addr;
                char buffer[INET_ADDRSTRLEN];
                if (inet_ntop(AF_INET, &addr->sin_addr, buffer, sizeof(buffer))) {
                    row[@"ipv4"] = @(buffer);
                    break;
                }
            }
        }
        freeifaddrs(interfaces);
    }

    // getifaddrs returns 32-bit counters. Use the 64-bit interface table.
    unsigned index = if_nametoindex(device);
    int mib[] = {CTL_NET, PF_ROUTE, 0, 0, NET_RT_IFLIST2, (int)index};
    size_t length = 0;
    if (!index || sysctl(mib, 6, NULL, &length, NULL, 0) || !length) return;
    NSMutableData *table = [NSMutableData dataWithLength:length];
    if (sysctl(mib, 6, table.mutableBytes, &length, NULL, 0)) return;
    const uint8_t *ptr = table.bytes;
    while (length >= sizeof(struct if_msghdr2)) {
        const struct if_msghdr2 *msg = (const struct if_msghdr2 *)ptr;
        if (!msg->ifm_msglen || msg->ifm_msglen > length) break;
        if (msg->ifm_type == RTM_IFINFO2 && msg->ifm_msglen >= sizeof(*msg)
            && msg->ifm_index == index) {
            row[@"rx_bytes"] = @(msg->ifm_data.ifi_ibytes);
            row[@"tx_bytes"] = @(msg->ifm_data.ifi_obytes);
            break;
        }
        length -= msg->ifm_msglen;
        ptr += msg->ifm_msglen;
    }
}

static NSDictionary *phyNames(void) {
    return @{@(kCWPHYMode11a): @"802.11a", @(kCWPHYMode11b): @"802.11b",
             @(kCWPHYMode11g): @"802.11g", @(kCWPHYMode11n): @"802.11n",
             @(kCWPHYMode11ac): @"802.11ac", @(kCWPHYMode11ax): @"802.11ax",
             @7: @"802.11be"}; // kCWPHYMode11be on recent SDKs
}

static NSDictionary *securityNames(void) {
    return @{@(kCWSecurityNone): @"Open", @(kCWSecurityWEP): @"WEP",
             @(kCWSecurityWPAPersonal): @"WPA Personal",
             @(kCWSecurityWPAPersonalMixed): @"WPA/WPA2 Personal",
             @(kCWSecurityWPA2Personal): @"WPA2 Personal",
             @(kCWSecurityPersonal): @"Personal", @(kCWSecurityDynamicWEP): @"Dynamic WEP",
             @(kCWSecurityWPAEnterprise): @"WPA Enterprise",
             @(kCWSecurityWPAEnterpriseMixed): @"WPA/WPA2 Enterprise",
             @(kCWSecurityWPA2Enterprise): @"WPA2 Enterprise",
             @(kCWSecurityEnterprise): @"Enterprise",
             @(kCWSecurityWPA3Personal): @"WPA3 Personal",
             @(kCWSecurityWPA3Enterprise): @"WPA3 Enterprise",
             @(kCWSecurityWPA3Transition): @"WPA2/WPA3 Transition",
             @(kCWSecurityOWE): @"OWE", @(kCWSecurityOWETransition): @"OWE Transition"};
}

static NSDictionary *connection(CWInterface *wifi, NSString *access) {
    NSMutableDictionary *row = [NSMutableDictionary dictionary];
    row[@"permission"] = access;
    row[@"interface"] = wifi.interfaceName;
    BOOL powerOn = wifi.powerOn;
    row[@"power"] = @(powerOn);
    row[@"service_active"] = @(wifi.serviceActive);
    CWInterfaceMode mode = wifi.interfaceMode;
    BOOL authorised = [access isEqualToString:@"authorised"];
    NSString *ssid = authorised ? wifi.ssid : nil;
    NSString *bssid = authorised ? wifi.bssid : nil;
    CWChannel *channel = wifi.wlanChannel;
    NSInteger rssi = wifi.rssiValue;
    double rate = wifi.transmitRate;
    CWPHYMode phy = wifi.activePHYMode;
    if (!powerOn || mode == kCWInterfaceModeHostAP ||
        (!ssid && !bssid && rssi == 0 && rate == 0 && phy == kCWPHYModeNone)) {
        row[@"status"] = @"disconnected";
        row[@"message"] = powerOn ? @"No Wi-Fi association." : @"Wi-Fi is switched off.";
        if (powerOn && mode == kCWInterfaceModeStation && !authorised) {
            row[@"status"] = @"unavailable";
            row[@"message"] = @"Wi-Fi association unavailable. Check Location Services.";
        }
        return row;
    }

    row[@"status"] = @"connected";
    if (authorised) {
        row[@"ssid"] = ssid;
        row[@"bssid"] = bssid.lowercaseString;
        row[@"ssid_hex"] = hex(wifi.ssidData);
    }
    row[@"country"] = wifi.countryCode;
    row[@"phy"] = phyNames()[@(phy)];
    row[@"security"] = securityNames()[@(wifi.security)];
    if (rate > 0) row[@"tx_rate"] = @(rate);
    NSInteger power = wifi.transmitPower;
    if (power > 0) row[@"tx_power_mw"] = @(power);
    addChannel(row, channel);
    addSignal(row, rssi, wifi.noiseMeasurement);
    // Separate CoreWLAN property reads can straddle a roam or channel change.
    // Keep the survey snapshot but prevent it being used in a locked comparison.
    if (authorised) {
        CWChannel *after = wifi.wlanChannel;
        if (!bssid.length || ![bssid isEqualToString:wifi.bssid]) {
            row[@"link_warning"] = @"The associated BSSID changed or became unavailable during the reading.";
        } else if (!after || ![channel isEqualToChannel:after]) {
            row[@"link_warning"] = @"The Wi-Fi channel changed or became unavailable during the reading.";
        }
    }
    addCounters(row, wifi.interfaceName);
    return row;
}

static NSDictionary *scan(CWInterface *wifi) {
    if (!wifi.powerOn) return @{@"error": @"Switch Wi-Fi on before scanning."};
    NSError *error = nil;
    // No target SSID. Keep unnamed radios in the channel map when returned.
    NSSet<CWNetwork *> *networks = [wifi scanForNetworksWithSSID:nil includeHidden:YES error:&error];
    if (!networks) return @{@"error": error.localizedDescription ?: @"CoreWLAN scan failed."};
    NSMutableArray *rows = [NSMutableArray array];
    NSDictionary *phys = phyNames();
    NSDictionary *modes = securityNames();
    NSArray *ordered = [phys.allKeys sortedArrayUsingSelector:@selector(compare:)];
    for (CWNetwork *net in networks) {
        NSMutableDictionary *row = [NSMutableDictionary dictionary];
        row[@"interface"] = wifi.interfaceName;
        row[@"ssid"] = net.ssid;
        row[@"ssid_hex"] = hex(net.ssidData);
        row[@"bssid"] = net.bssid.lowercaseString;
        row[@"country"] = net.countryCode;
        NSData *ies = net.informationElementData;
        if (ies.length <= 65535) row[@"ie_hex"] = hex(ies);
        row[@"ibss"] = @(net.ibss);
        if (net.beaconInterval > 0) row[@"beacon_interval_ms"] = @(net.beaconInterval);
        addSignal(row, net.rssiValue, net.noiseMeasurement);
        addChannel(row, net.wlanChannel);
        NSMutableArray *capabilities = [NSMutableArray array];
        for (NSNumber *key in ordered) {
            if ([net supportsPHYMode:key.integerValue]) [capabilities addObject:phys[key]];
        }
        row[@"phy"] = capabilities.lastObject;
        row[@"phy_modes"] = capabilities;
        NSMutableArray *security = [NSMutableArray array];
        for (NSNumber *key in [modes.allKeys sortedArrayUsingSelector:@selector(compare:)]) {
            if (key.integerValue == kCWSecurityPersonal || key.integerValue == kCWSecurityEnterprise)
                continue; // These are groups of the individual modes above.
            if ([net supportsSecurity:key.integerValue]) [security addObject:modes[key]];
        }
        row[@"security_modes"] = security;
        if (security.count) row[@"security"] = [security componentsJoinedByString:@", "];
        [rows addObject:row];
    }
    return @{@"networks": rows};
}

static NSDictionary *run(NSString *command) {
    if ([command isEqualToString:@"version"]) return @{@"version": @"0.1"};
    if ([command isEqualToString:@"permission"]) return @{@"permission": permission(YES)};
    if (![command isEqualToString:@"scan"] && ![command isEqualToString:@"connection"])
        return @{@"error": @"Unknown radio command."};
    NSString *access = permission(NO);
    CWInterface *wifi = [CWWiFiClient sharedWiFiClient].interface;
    if (!wifi) return @{@"error": @"No macOS Wi-Fi interface found."};
    if ([command isEqualToString:@"connection"]) return connection(wifi, access);
    if (![access isEqualToString:@"authorised"]) return @{@"permission": access};
    return scan(wifi);
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        // Complete the same AppKit launch even for the short version check.
        // Only run() decides whether to touch Core Location or CoreWLAN.
        [NSApplication sharedApplication];
        [NSApp finishLaunching];
        NSDictionary *result = run(argc > 1 ? @(argv[1]) : @"");
        NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        if (!data) return 1;
        [[NSFileHandle fileHandleWithStandardOutput] writeData:data];
    }
    return 0;
}
