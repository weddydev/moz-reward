#!/bin/bash
# isolate.sh <laptop ip> <port,port>: cuts the rehearsal host off (P5-12 step K). Run as root on the rehearsal VM,
# never on a real host, once Docker and the images are in place and before the restored app starts. Containers may
# reach only the laptop's stand-ins (MinIO, Mailpit) and each other, so a restored outbox can't mail anyone or
# touch staging's services; the VPS itself is refused from the host too. In the mangle table, so Docker's filter
# rules and moz-origin-firewall's stay exactly as on the VPS.
set -Eeuo pipefail

laptop=${1:?usage: isolate.sh <laptop ip> <port,port>}
ports=${2:?usage: isolate.sh <laptop ip> <port,port>}
readonly VPS=72.61.17.208

((EUID == 0)) || { echo "isolate: run as root" >&2; exit 1; }
[[ $(hostname) == lima-moz-rehearsal ]] || { echo "isolate: this is not the rehearsal VM" >&2; exit 1; }
[[ $laptop =~ ^[0-9.]+$ && $ports =~ ^[0-9]+(,[0-9]+)*$ ]] || { echo "isolate: bad arguments" >&2; exit 1; }

iptables -w 10 -t mangle -N MOZ-REHEARSAL 2>/dev/null || iptables -w 10 -t mangle -F MOZ-REHEARSAL
iptables -w 10 -t mangle -A MOZ-REHEARSAL -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
iptables -w 10 -t mangle -A MOZ-REHEARSAL -d "$laptop" -p tcp -m multiport --dports "$ports" -j RETURN
# Docker's own networks (its default address pools); the laptop's other ports are not among them.
iptables -w 10 -t mangle -A MOZ-REHEARSAL -d "${laptop%.*}.0/24" -j DROP
iptables -w 10 -t mangle -A MOZ-REHEARSAL -d 172.16.0.0/12 -j RETURN
iptables -w 10 -t mangle -A MOZ-REHEARSAL -d 192.168.0.0/16 -j RETURN
iptables -w 10 -t mangle -A MOZ-REHEARSAL -j DROP
iptables -w 10 -t mangle -C FORWARD -j MOZ-REHEARSAL 2>/dev/null || iptables -w 10 -t mangle -I FORWARD 1 -j MOZ-REHEARSAL
iptables -w 10 -t mangle -C OUTPUT -d "$VPS" -j DROP 2>/dev/null || iptables -w 10 -t mangle -I OUTPUT 1 -d "$VPS" -j DROP
ip6tables -w 10 -t mangle -C FORWARD -j DROP 2>/dev/null || ip6tables -w 10 -t mangle -I FORWARD 1 -j DROP
echo "isolate: containers reach $laptop:$ports and each other only; $VPS is blocked"
