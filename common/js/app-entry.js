import './vendor/basecoat.min.js'
import './vendor/basecoat-drawer.min.js'
import { QLS } from './runtime.js'
import { bridge } from './bridge.js'
import { bridgeUI } from './bridge-ui.js'
import { timerProjection } from './timer-events.js'
import { composeCapabilities } from './facade.js'
import { MS } from '../../MAERS-Schedule/js/api.js'
import { scheduleApp } from '../../MAERS-Schedule/js/app.js'
import { timeline } from '../../MAERS-Schedule/js/timeline.js'
import { timeblockView } from '../../MAERS-Schedule/js/timeblock.js'
import { timerView } from '../../MAERS-Schedule/js/in-progress.js'
import { widgets } from '../../MAERS-Schedule/js/widgets.js'
import { QL } from '../../MAERS-QuantiLife/js/api.js'
import { quantiApp } from '../../MAERS-QuantiLife/js/app.js'
import { dietView } from '../../MAERS-QuantiLife/js/diet.js'
import { timeDetail } from '../../MAERS-QuantiLife/js/time-detail.js'
import { expectationView } from '../../MAERS-QuantiLife/js/expectations.js'
import { chart } from '../../MAERS-QuantiLife/js/chart.js'
import { report } from '../../MAERS-QuantiLife/js/report.js'
import { reportAggregator } from '../../MAERS-QuantiLife/js/report-aggregator.js'
import './workspace.js'
import './portal.js'
import './device-transfer-view.js'
import './project-guide.js'
import './pwa.js'

// 页面仅在此处发布现有兼容接口。
Object.assign(window, {
  QLS, MS: composeCapabilities(MS, scheduleApp, timeline, timeblockView, timerView, widgets),
  QL: composeCapabilities(QL, quantiApp, dietView, timeDetail, expectationView, report, chart, reportAggregator),
  MAERS_BRIDGE: composeCapabilities(bridge, timerProjection.timerEvents), MAERS_BRIDGE_UI: bridgeUI,
})
