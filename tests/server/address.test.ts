import { expect, test } from 'bun:test'
import { clientAddress } from '../../src/server/address'

test('X-Real-IP верим только от своей машины и частных сетей', () => {
  for (const near of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '172.18.0.1', '::ffff:172.18.0.1', '10.0.0.5', '192.168.1.2']) {
    expect(clientAddress(near, '203.0.113.7')).toBe('203.0.113.7')
  }
  for (const far of ['8.8.8.8', '::ffff:8.8.8.8', '172.32.0.1']) expect(clientAddress(far, '203.0.113.7')).toBe(far)
})

test('nginx не передал адрес или передал мусор, человек неизвестен', () => {
  for (const junk of [null, '', 'localhost', '1.2.3', '203.0.113.7, 8.8.8.8']) expect(clientAddress('127.0.0.1', junk)).toBe(null)
  expect(clientAddress('8.8.8.8', null)).toBe('8.8.8.8')
})

test('у одного дома в IPv6 миллиарды адресов, считаем их за один', () => {
  const home = clientAddress('127.0.0.1', '2a02:6b8:c1:200::1')
  expect(clientAddress('127.0.0.1', '2a02:6b8:c1:200:a:b:c:d')).toBe(home)
  expect(clientAddress('127.0.0.1', '2a02:6b8:c1:201::1')).not.toBe(home)
})
