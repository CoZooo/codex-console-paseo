import type { PluginLaunchWrap } from '@getpaseo/plugin/server'
import { proxyHost, type Proxy } from './proxy.ts'

export function launch(lease: {port:number; secret:string}, proxy: Proxy) {
  const address = 'http://127.0.0.1:' + lease.port + '/v1'
  const system = 'http://' + proxyHost(proxy)
  const localProxy = ['localhost', '127.0.0.1', '::1'].includes(proxy.host)
  const profile = [
    '(version 1)', '(allow default)', '(deny network-outbound (remote ip "*:*"))',
    '(allow network-outbound (remote tcp "localhost:' + lease.port + '"))',
    localProxy ? '(allow network-outbound (remote tcp "localhost:' + proxy.port + '"))' : '',
  ].join(' ')
  const provider = 'model_providers.codex_console={name="Codex Console",base_url="' + address +
    '",env_key="CODEX_CONSOLE_SESSION",wire_api="responses",supports_websockets=false,request_max_retries=0,stream_max_retries=0}'
  const args = [
    'model_provider="codex_console"', provider,
    'check_for_update_on_startup=false', 'analytics.enabled=false',
    'features.enable_request_compression=false',
    'shell_environment_policy.exclude=["CODEX_CONSOLE_SESSION"]',
  ].map(value => " -c '" + value + "'").join('')
  const script = [
    'for arg do',
    '  if [ "$arg" = app-server ]; then',
    '    exec /usr/bin/sandbox-exec -p \'' + profile + '\' "$@"' + args,
    '  fi',
    'done',
    'unset CODEX_CONSOLE_SESSION',
    'exec "$@"',
  ].join('\n')
  const wrap: PluginLaunchWrap = ['/bin/sh','-c',script,'codex-console']
  const env = {
    OPENAI_BASE_URL:address,
    HTTP_PROXY:system, HTTPS_PROXY:system, ALL_PROXY:system,
    http_proxy:system, https_proxy:system, all_proxy:system,
    NO_PROXY:'127.0.0.1,localhost,::1', no_proxy:'127.0.0.1,localhost,::1',
    CODEX_CONSOLE_SESSION:lease.secret,
  }
  return {wrap,env}
}
