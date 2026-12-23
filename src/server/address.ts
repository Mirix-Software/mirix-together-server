// Кто к нам пришёл. По адресу считаем соединения и неудачные попытки, никуда его не пишем.
import { BlockList, isIP } from 'node:net'

/** Своя машина и частные сети. Оттуда приходит только nginx. */
const near = new BlockList()
near.addSubnet('127.0.0.0', 8, 'ipv4')
near.addSubnet('10.0.0.0', 8, 'ipv4')
near.addSubnet('172.16.0.0', 12, 'ipv4')
near.addSubnet('192.168.0.0', 16, 'ipv4')
near.addSubnet('::1', 128, 'ipv6')
near.addSubnet('fc00::', 7, 'ipv6')
near.addSubnet('fe80::', 10, 'ipv6')

/**
 * Заголовку X-Real-IP верим, только если соединение пришло от соседа. Иначе его мог написать кто угодно.
 * null - сосед не сказал, кто за ним.
 */
export function clientAddress(peer: string, realIp: string | null): string | null {
  if (!near.check(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4')) return household(peer)
  return realIp !== null && isIP(realIp) !== 0 ? household(realIp) : null
}

/** Сайты к серверу не пускаем. У программ заголовка нет, подделать его они могут и так. */
export function isFromSite(origin: string | null): boolean {
  return origin !== null && !/^(chrome|moz)-extension:\/\//.test(origin)
}

/** В IPv6 одному дому выдают сразу 2 в степени 64 адресов, поэтому считаем их за один. */
function household(ip: string): string {
  if (isIP(ip) !== 6) return ip
  const [head = '', tail = ''] = ip.split('::')
  const groups = head.split(':').filter(Boolean)
  const rest = tail.split(':').filter(Boolean)
  if (/\.\d+$/.test(ip)) return ip
  while (groups.length + rest.length < 8) groups.push('0')
  return [...groups, ...rest].slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(':')
}
