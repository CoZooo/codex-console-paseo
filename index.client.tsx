import type { PluginClientContext, PluginScreenParams, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useLayoutEffect, useState } from "react";
import { Page } from "./client/page.tsx";
import { Pressable, Text, View } from "react-native";
import { Accounts, Routing } from "./client/accounts.tsx";
import { useTranslation } from "@getpaseo/plugin/client";
import { messages } from "./client/messages.ts";
import { Agents, registerAgents } from "./client/agents.tsx";
import { AgentAccount, DraftAccount, Sidebar } from "./client/shortcuts.tsx";
import { ConsoleEntry } from "./client/sidebar.tsx";
import { Stats } from "./client/stats.tsx";
import { SessionPanel } from "./client/session.tsx";
import { Button, ConsoleTheme, ui, useTheme } from "./client/ui.tsx";
import { consoleTheme, useAppearance } from "./client/appearance.tsx";
import { registerTimeline } from "./client/timeline/index.tsx";
import { registerWorkflow } from "./client/workflow.tsx";
import { registerBottom } from "./client/bottom/index.tsx";
import { SessionManager, registerCommands } from "./client/management.tsx";
import { PricingPanel } from "./client/pricing.tsx";
import { PricingContext } from "./client/priceLink.tsx";
import { Resets } from "./client/resets.tsx";
import { ModelRadar } from "./client/radar.tsx";
import { Fingerprint } from "./client/fingerprint/index.tsx";

const tabs = [
  ["accounts", "Users", "accounts"],
  ["stats", "ChartColumn", "stats"],
  ["resets", "CalendarClock", "resets"],
  ["fingerprint", "Fingerprint", "fingerprint"],
  ["radar", "Radar", "radar"],
  ["agents", "Bot", "agents"],
  ["sessions", "PanelsTopLeft", "sessions"],
  ["settings", "Settings2", "settings"],
] as const;

type Tab=typeof tabs[number][0]
type ScreenProps=PluginSurfaceProps & { params?:PluginScreenParams }

function Navigation({tab,select,compact,radar}:{tab:Tab;select:(tab:Tab)=>void;compact:boolean;radar:boolean}) {
  const {t}=useTranslation(messages)
  const {c,small}=useTheme()
  const items=tabs.filter(([id])=>id!=='radar'||radar)
  const split=Math.ceil(items.length/2)
  if (!compact) return <View style={ui.wrap}>
    {items.map(([id,icon,label])=>
      <Button key={id} icon={icon} label={t(label)} selected={id===tab} primary={id===tab} onPress={()=>select(id)}/>)}
  </View>
  return <View style={{gap:5}}>
    {[items.slice(0,split),items.slice(split)].map(group=><View key={group[0][0]} style={{...ui.row,alignItems:"stretch",gap:5}}>
      {group.map(([id,,label])=>{
        const selected=id===tab
        const name=id==="fingerprint"?"compactFingerprint":id==="radar"?"compactRadar":id==="resets"?"compactResets":label
        return <Pressable key={id} accessibilityRole="button" accessibilityLabel={t(label)}
          accessibilityState={{selected}} onPress={()=>select(id)}
          style={({pressed})=>({...ui.grow,alignItems:"center",justifyContent:"center",minHeight:40,
            paddingHorizontal:3,paddingVertical:5,borderRadius:8,borderWidth:1,
            borderColor:selected?c.accent:c.border,backgroundColor:selected?c.accent:pressed?c.surface2:c.surface0})}>
          <Text style={{textAlign:"center",fontSize:small,fontWeight:selected?"600":"500",
            color:selected?c.accentForeground:c.foreground}}>{t(name)}</Text>
        </Pressable>
      })}
    </View>)}
  </View>
}

function Console(props:ScreenProps) {
  return <Pages key={props.host.id} {...props}/>
}

function Pages(props:ScreenProps) {
  const { host,params,layout }=props
  const appearance=useAppearance(host.id)
  const theme=consoleTheme(props.theme,appearance.theme)
  const radar=appearance.showRadar===true
  const target=tabs.find(([id])=>id===params?.tab&&(id!=='radar'||radar))?.[0]??'accounts'
  const [tab,setTab]=useState<Tab>(target)
  const [width,setWidth]=useState(0)
  const [pricing,setPricing]=useState<string|null>(params?.tab==='pricing'?params.model??'':null)
  const [jump,setJump]=useState<{account?:string;thread?:string}>({account:params?.account,thread:params?.thread})
  useLayoutEffect(()=>{if (!radar && tab==='radar') setTab('settings')},[radar,tab])
  useLayoutEffect(()=>{
    setTab(target)
    setPricing(params?.tab==='pricing'?params.model??'':null)
    if (target==='stats') setJump({account:params?.account,thread:params?.thread})
  },[target,params?.tab,params?.model,params?.thread,params?.account,params?.workspace,params?.agent])
  const compact=layout.compact||width<560
  const showUsage=(account:string)=>{setJump({account});setTab('stats')}
  return <ConsoleTheme.Provider value={theme}>
    <PricingContext.Provider value={model=>setPricing(model??'')}>
      <View style={{...ui.grow,backgroundColor:theme.colors.surface0}}>
        <View onLayout={e=>{const w=e.nativeEvent.layout.width;if(w>0)setWidth(w)}}
          style={{...ui.grow,width:"100%",maxWidth:1120,alignSelf:"center",paddingHorizontal:compact?12:24,paddingTop:compact?12:20}}>
          <View style={ui.grow}>
            <View pointerEvents={pricing===null?'auto':'none'} accessibilityElementsHidden={pricing!==null}
              importantForAccessibility={pricing===null?'auto':'no-hide-descendants'}
              style={{...ui.grow,gap:12,opacity:pricing===null?1:0}}>
              <Navigation tab={tab} select={setTab} compact={compact||width<(radar?1020:930)} radar={radar}/>
              <View style={ui.grow}>
                <Page visible={tab==='accounts'&&pricing===null}>
                  <Accounts host={host.id} width={width} compact={compact} showUsage={showUsage}/>
                </Page>
                <Page visible={tab==='stats'&&pricing===null}>
                  <Stats host={host.id} width={width} thread={params?.thread} jump={jump}/>
                </Page>
                <Page visible={tab==='resets'&&pricing===null}>
                  <Resets host={host.id} width={width} showUsage={showUsage}/>
                </Page>
                <Page visible={tab==='fingerprint'&&pricing===null}>
                  <Fingerprint host={host.id} width={width}/>
                </Page>
                {radar?<Page visible={tab==='radar'&&pricing===null}>
                  <ModelRadar host={host.id} width={width}/>
                </Page>:null}
                <Page visible={tab==='settings'&&pricing===null}>
                  <Routing host={host.id} openAccounts={()=>setTab('accounts')} showUsage={showUsage}/>
                </Page>
                <Page visible={tab==='sessions'&&pricing===null}>
                  <SessionManager host={host.id} workspace={params?.workspace} focus={params?.agent} navigation={props.navigation}/>
                </Page>
                <Page visible={tab==='agents'&&pricing===null}><Agents {...props} theme={theme}
                  showThread={thread=>{setJump({thread});setTab('stats')}}/></Page>
              </View>
            </View>
            {pricing!==null?<View style={{position:'absolute',top:0,bottom:0,left:0,right:0,backgroundColor:theme.colors.surface0}}>
              <PricingPanel host={host.id} focus={pricing||undefined} close={()=>setPricing(null)}/>
            </View>:null}
          </View>
        </View>
      </View>
    </PricingContext.Provider>
  </ConsoleTheme.Provider>
}

export default function contribute(client: PluginClientContext) {
  const title = messages.message("title");
  const id = "console";
  const dispose = [
    registerAgents(client),
    registerTimeline(client),
    registerWorkflow(client),
    registerCommands(client),
    client.addScreen({ id, title, Component: Console }),
    client.addSettingsScreen({ id, title, icon: "Gauge", Component: Console }),
    client.addSidebarHeaderItem({ id:"open-console", title, Component:ConsoleEntry }),
    client.addSlashCommand({
      name:"codex-console",description:messages.message("openConsole"),argumentHint:messages.message("noArguments"),
      context:"agent",onSubmit:({openScreen})=>openScreen({screenId:id}),
    }),
    client.addCommandCenterItem({
      id, title, icon: "Gauge", context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: id }),
    }),
    client.addSidebarFooterItem({ id, title, Component: Sidebar }),
    client.addCommandCenterItem({
      id:"fingerprint",title:messages.message("fingerprint"),icon:"Fingerprint",context:"global",
      onSelect:({openScreen})=>openScreen({screenId:id,params:{tab:"fingerprint"}}),
    }),
    client.addCommandCenterItem({
      id:"resets", title:messages.message("resets"), icon:"CalendarClock", context:"global",
      onSelect:({openScreen})=>openScreen({screenId:id,params:{tab:"resets"}}),
    }),
    client.addCommandCenterItem({
      id:'pricing',title:messages.message('pricing'),icon:'Tags',context:'global',
      onSelect:({openScreen})=>openScreen({screenId:id,params:{tab:'pricing'}}),
    }),
    client.addAgentPanel({
      id: "session-usage", title: messages.message("sessionUsage"), icon: "ChartColumn",
      locations: ["explorer"], Component: SessionPanel,
    }),
    client.addSlashCommand({
      name:"codex-context", description:messages.message("openContext"), argumentHint:messages.message("noArguments"),
      context:"agent",onSubmit:({agent,workspaceLayout})=>{
        workspaceLayout.open({panelId:"session-usage",params:{agentId:agent.id}},{placement:{type:"explorer"}})
        workspaceLayout.explorer.show()
      },
    }),
    client.addCommandCenterItem({
      id: "usage", title: messages.message("showStats"), icon: "ChartColumn", context: "global",
      onSelect: ({ openScreen }) => openScreen({ screenId: id, params: { tab: "stats" } }),
    }),
    registerBottom(client),
    client.addComposerItem({ id: "account", Component: props=><DraftAccount {...props} openScreen={value=>client.openScreen(value)}/> }),
    client.addComposerPillItem({ id: "session", title: messages.message("sessionUsage"), Component: AgentAccount }),
  ];
  return () => dispose.forEach(remove => remove());
}
