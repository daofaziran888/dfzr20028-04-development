/**
 * 土样复测：同一棵树不同取样深度（浅层/深层）各自独立核验。
 *
 * 规则要点：
 * - 按确认读数（已确认土壤数据的 pH 值）与该层复测阈值比较，判定该层样本能否作为改土依据；
 *   低于门槛开「土样复测单」，从复壮工程的原改土验收进入办理。
 * - 复测单开单时快照旧读数与复测门槛，之后档案里阈值改动不影响已开的单；
 *   已经用旧读数签过的复壮记录保持当时的阈值和原结论，不再开单。
 * - 经办人可凭可独立核验的已签校准值办结该层核验；只有草稿、或独立校准服务
 *   暂时查不到（不可独立核验）时不能放行，留下原验收待核，待样本源恢复以后再核。
 * - 已核深层不等于已核浅层：深层读数、深层校准证明都不能替代浅层办结。
 * - 同一次校准文件重送（弱网重试等）幂等：不再开一笔超限记录和改土结果。
 * - 复测单持久化在 localStorage，模块不保留内存态，弱网退出后凭原号找回办件；
 *   两台手机分别办不同层的件时，等待期间两层办件互不取消。
 */
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

export type DepthLayer = '浅层' | '深层'
export type RetestStatus = '待复测' | '待样本恢复' | '已办结'

/** 复测阈值缺省值（土壤数据未填复测阈值时兜底） */
export const DEFAULT_RETEST_THRESHOLD = 5.8

export interface CalibrationProof {
  fileId: string // 校准文件编号：同一文件重送不重复开超限与改土结果
  layer: DepthLayer // 证明对应的取样深度层
  value: number // 校准值
  status: '草稿' | '已签' // 实验室签认状态：只有草稿不能放行
  verifiable: boolean // 是否可独立核验（独立校准服务可查）
}

export interface RetestOrder {
  orderNo: string // 原号：弱网退出后凭此找回该次办理
  restoreId: number // 关联的复壮工程（原改土验收）
  soilId: number // 触发复测的土壤数据
  treeCode: string
  layer: DepthLayer
  oldReading: number // 旧读数（开单时快照）
  threshold: number // 复测门槛（开单时快照，之后不随档案改动）
  status: RetestStatus
  conclusion: string
  proofs: CalibrationProof[]
  createdAt: string
  closedAt: string | null
}

export interface ImprovementResult {
  orderNo: string
  restoreId: number
  treeCode: string
  layer: DepthLayer
  source: string // 校准文件编号或「复测读数」
  reading: number
  threshold: number
  conclusion: string
  closedAt: string
}

export interface LayerJudgement {
  soilId: number
  treeCode: string
  layer: DepthLayer
  reading: number
  threshold: number
  needsRetest: boolean
  canUseAsBasis: boolean
  message: string
}

export interface RetestTodo {
  orderNo: string
  treeCode: string
  layer: DepthLayer
  status: RetestStatus
  oldReading: number
  threshold: number
  restoreId: number
  conclusion: string
}

const ORDERS_KEY = 'ancient-tree-patrol:soil-retest-orders'
const RESULTS_KEY = 'ancient-tree-patrol:soil-retest-results'

// 每次都直接读写 localStorage，不留模块级缓存：
// 弱网退出重进、另一台手机同步过来的数据，读到的都是同一份持久化结果。
function loadOrders(): RetestOrder[] {
  try {
    const raw = localStorage.getItem(ORDERS_KEY)
    return raw ? (JSON.parse(raw) as RetestOrder[]) : []
  } catch {
    return []
  }
}

function saveOrders(orders: RetestOrder[]): void {
  localStorage.setItem(ORDERS_KEY, JSON.stringify(orders))
}

function loadResults(): ImprovementResult[] {
  try {
    const raw = localStorage.getItem(RESULTS_KEY)
    return raw ? (JSON.parse(raw) as ImprovementResult[]) : []
  } catch {
    return []
  }
}

function saveResults(results: ImprovementResult[]): void {
  localStorage.setItem(RESULTS_KEY, JSON.stringify(results))
}

/** 清空复测单与改土结果（回到初始状态/测试用） */
export function resetRetestStore(): void {
  localStorage.removeItem(ORDERS_KEY)
  localStorage.removeItem(RESULTS_KEY)
}

function layerOf(row: EntryRow): DepthLayer | null {
  const layer = String(row['土样深度'] ?? '')
  return layer === '浅层' || layer === '深层' ? layer : null
}

function thresholdOf(row: EntryRow): number {
  const raw = Number(row['复测阈值'])
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_RETEST_THRESHOLD
}

/** 按确认读数判定该层样本能否作为改土依据 */
export function judgeSampleBasis(soilId: number): LayerJudgement {
  const row = listRows('soil').find((r: EntryRow) => Number(r.id) === Number(soilId))
  if (!row) throw new Error(`没有找到编号为 ${soilId} 的土壤数据`)
  if (row.status !== '已确认') {
    throw new Error(`土壤数据${soilId}的读数尚未确认，不能作为改土依据`)
  }
  const layer = layerOf(row)
  if (!layer) throw new Error(`土壤数据${soilId}未登记土样深度（浅层/深层），无法按层判定`)
  const reading = Number(row['pH值'])
  if (!Number.isFinite(reading)) throw new Error(`土壤数据${soilId}的pH值不是有效读数`)
  const threshold = thresholdOf(row)
  const needsRetest = reading < threshold
  return {
    soilId: Number(soilId),
    treeCode: String(row['树木编号'] ?? ''),
    layer,
    reading,
    threshold,
    needsRetest,
    canUseAsBasis: !needsRetest,
    message: needsRetest
      ? `${layer}确认读数${reading}低于复测门槛${threshold}，该层样本需复测，暂不能作为改土依据`
      : `${layer}确认读数${reading}达到复测门槛${threshold}，该层样本可作为改土依据`,
  }
}

/** 从复壮工程的原改土验收开土样复测单 */
export function openRetestOrder(input: {
  restoreId: number
  soilId: number
}): { ok: boolean; message: string; order?: RetestOrder; existing?: boolean } {
  const restore = listRows('restore').find((r: EntryRow) => Number(r.id) === Number(input.restoreId))
  if (!restore) return { ok: false, message: `没有找到编号为 ${input.restoreId} 的复壮方案` }
  if (restore.status === '已确认') {
    // 已经用旧读数签过的复壮记录保持当时的阈值和原结论
    return {
      ok: false,
      message: `复壮方案${input.restoreId}已按当时的复测门槛签认，保持原结论，不再开立复测单`,
    }
  }
  if (restore.status !== '草稿' && restore.status !== '待确认') {
    return { ok: false, message: `复壮方案${input.restoreId}当前状态「${restore.status}」，不能开立复测单` }
  }

  let judgement: LayerJudgement
  try {
    judgement = judgeSampleBasis(input.soilId)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '土样判定失败' }
  }
  if (String(restore['树木编号'] ?? '') !== judgement.treeCode) {
    return {
      ok: false,
      message: `土样${input.soilId}（${judgement.treeCode}）与复壮方案${input.restoreId}（${String(restore['树木编号'] ?? '')}）树木编号不一致`,
    }
  }
  if (!judgement.needsRetest) {
    return {
      ok: false,
      message: `${judgement.layer}确认读数${judgement.reading}已达复测门槛${judgement.threshold}，无需复测，可直接作为改土依据`,
    }
  }

  const orders = loadOrders()
  const opened = orders.find(
    (o) => o.treeCode === judgement.treeCode && o.layer === judgement.layer && o.status !== '已办结',
  )
  if (opened) {
    // 已开始的复测不重复开单
    return {
      ok: true,
      existing: true,
      order: opened,
      message: `该树${judgement.layer}已开立复测单${opened.orderNo}（已开始的复测），不重复开单`,
    }
  }

  const seq = orders.filter((o) => o.treeCode === judgement.treeCode && o.layer === judgement.layer).length + 1
  const orderNo = `RT-${judgement.treeCode}-${judgement.layer === '浅层' ? 'S' : 'D'}-${String(seq).padStart(2, '0')}`
  const order: RetestOrder = {
    orderNo,
    restoreId: Number(input.restoreId),
    soilId: Number(input.soilId),
    treeCode: judgement.treeCode,
    layer: judgement.layer,
    oldReading: judgement.reading,
    threshold: judgement.threshold,
    status: '待复测',
    conclusion: '',
    proofs: [],
    createdAt: new Date().toISOString(),
    closedAt: null,
  }
  saveOrders([...orders, order])
  return {
    ok: true,
    order,
    message: `已开立${judgement.layer}复测单${orderNo}：旧读数${judgement.reading}低于复测门槛${judgement.threshold}，待复测`,
  }
}

/** 提交校准证明：可独立核验的已签校准值可办结该层核验 */
export function submitCalibration(
  orderNo: string,
  proof: CalibrationProof,
): { ok: boolean; message: string; duplicated?: boolean; order?: RetestOrder } {
  const orders = loadOrders()
  const index = orders.findIndex((o) => o.orderNo === orderNo)
  if (index < 0) return { ok: false, message: `没有找到复测单${orderNo}，请核对原号` }
  const order = orders[index]

  if (proof.layer !== order.layer) {
    // 已核深层不等于已核浅层，反之亦然
    return {
      ok: false,
      message: `复测单${orderNo}是${order.layer}办件，${proof.layer}校准证明不能用于办结（已核${proof.layer}不等于已核${order.layer}）`,
    }
  }

  const sameFileHere = order.proofs.find((p) => p.fileId === proof.fileId)
  if (
    sameFileHere &&
    sameFileHere.status === proof.status &&
    sameFileHere.verifiable === proof.verifiable &&
    sameFileHere.value === proof.value &&
    sameFileHere.layer === proof.layer
  ) {
    // 同一次校准文件重送：幂等，不再开一笔超限和改土结果
    return {
      ok: true,
      duplicated: true,
      order,
      message: `校准文件${proof.fileId}已随复测单${orderNo}受理，重送不再开立超限记录与改土结果`,
    }
  }
  const holder = orders.find((o) => o.orderNo !== orderNo && o.proofs.some((p) => p.fileId === proof.fileId))
  if (holder) {
    return {
      ok: true,
      duplicated: true,
      order: holder,
      message: `校准文件${proof.fileId}已随复测单${holder.orderNo}受理，不能重复用于${orderNo}`,
    }
  }
  if (order.status === '已办结') {
    return { ok: false, message: `复测单${orderNo}已办结，不再受理新的校准证明` }
  }

  // 同一文件补全了独立核验（如校准服务恢复）：更新签认状态后在原单上重新判定，不重复开单
  const proofs = sameFileHere
    ? order.proofs.map((p) => (p.fileId === proof.fileId ? proof : p))
    : [...order.proofs, proof]
  const next: RetestOrder = { ...order, proofs }

  let message: string
  if (proof.status === '已签' && proof.verifiable && proof.value >= order.threshold) {
    next.status = '已办结'
    next.closedAt = new Date().toISOString()
    next.conclusion = `凭可独立核验的已签校准值${proof.value}办结${order.layer}核验（复测门槛${order.threshold}），该层样本可作为改土依据`
    message = `复测单${orderNo}已办结：${next.conclusion}`
  } else if (proof.status === '已签' && proof.verifiable) {
    next.status = '待样本恢复'
    next.conclusion = `已签校准值${proof.value}仍低于复测门槛${order.threshold}，不能放行，待样本源恢复后复测`
    message = `复测单${orderNo}未办结：${next.conclusion}`
  } else {
    // 只有草稿、或独立校准服务暂时查不到：不能放行，留下原验收待核
    next.status = '待样本恢复'
    const reason = proof.status !== '已签' ? '校准证明仍是草稿，未经实验室签认' : '独立校准服务暂时查不到，校准签认不可独立核验'
    next.conclusion = `${reason}，校准值${proof.value}不能放行，原验收留待样本源恢复后再核`
    message = `复测单${orderNo}未办结：${next.conclusion}`
  }

  const nextOrders = [...orders]
  nextOrders[index] = next
  saveOrders(nextOrders)
  if (next.status === '已办结') {
    appendResult(next, proof.fileId, proof.value)
    syncRestoreAcceptance(next)
  }
  return { ok: true, order: next, message }
}

/** 样本源恢复以后再核：复测读数达到门槛则办结 */
export function confirmByResample(
  orderNo: string,
  reading: number,
): { ok: boolean; message: string; order?: RetestOrder } {
  const orders = loadOrders()
  const index = orders.findIndex((o) => o.orderNo === orderNo)
  if (index < 0) return { ok: false, message: `没有找到复测单${orderNo}，请核对原号` }
  const order = orders[index]
  if (order.status === '已办结') return { ok: false, message: `复测单${orderNo}已办结` }
  if (!Number.isFinite(reading)) return { ok: false, message: '复测读数无效' }

  const next: RetestOrder = { ...order }
  if (reading >= order.threshold) {
    next.status = '已办结'
    next.closedAt = new Date().toISOString()
    next.conclusion = `样本源恢复后复测读数${reading}达到复测门槛${order.threshold}，该层样本可作为改土依据`
  } else {
    next.conclusion = `样本源恢复后复测读数${reading}仍低于复测门槛${order.threshold}，继续留待再核`
  }
  const nextOrders = [...orders]
  nextOrders[index] = next
  saveOrders(nextOrders)
  if (next.status === '已办结') {
    appendResult(next, '复测读数', reading)
    syncRestoreAcceptance(next)
  }
  return {
    ok: true,
    order: next,
    message: next.status === '已办结' ? `复测单${orderNo}已办结：${next.conclusion}` : `复测单${orderNo}未办结：${next.conclusion}`,
  }
}

/** 真实复测待办：所有未办结的复测单 */
export function retestTodos(treeCode?: string): RetestTodo[] {
  return loadOrders()
    .filter((o) => o.status !== '已办结' && (!treeCode || o.treeCode === treeCode))
    .map((o) => ({
      orderNo: o.orderNo,
      treeCode: o.treeCode,
      layer: o.layer,
      status: o.status,
      oldReading: o.oldReading,
      threshold: o.threshold,
      restoreId: o.restoreId,
      conclusion: o.conclusion,
    }))
}

/** 凭原号找回该次办理（弱网退出后重进） */
export function findOrder(orderNo: string): RetestOrder | undefined {
  return loadOrders().find((o) => o.orderNo === orderNo)
}

/** 同一棵树各深度层的办件：浅层、深层各自独立，互不取消 */
export function layerCases(treeCode: string): {
  orders: RetestOrder[]
  shallow: RetestOrder | null
  deep: RetestOrder | null
} {
  const orders = loadOrders().filter((o) => o.treeCode === treeCode)
  const latest = (layer: DepthLayer): RetestOrder | null => {
    const list = orders.filter((o) => o.layer === layer)
    return list.length ? list[list.length - 1] : null
  }
  return { orders, shallow: latest('浅层'), deep: latest('深层') }
}

/** 该层样本当前能否作为改土依据：本层已办结，或本层确认读数已达门槛 */
export function canUseAsBasis(treeCode: string, layer: DepthLayer): boolean {
  if (loadOrders().some((o) => o.treeCode === treeCode && o.layer === layer && o.status === '已办结')) {
    return true
  }
  return listRows('soil')
    .filter(
      (r: EntryRow) =>
        String(r['树木编号'] ?? '') === treeCode && layerOf(r) === layer && r.status === '已确认',
    )
    .some((r: EntryRow) => {
      const reading = Number(r['pH值'])
      return Number.isFinite(reading) && reading >= thresholdOf(r)
    })
}

/** 改土结果清单（一单只出一笔） */
export function listImprovementResults(treeCode?: string): ImprovementResult[] {
  return loadResults().filter((r) => !treeCode || r.treeCode === treeCode)
}

function appendResult(order: RetestOrder, source: string, reading: number): void {
  const results = loadResults()
  if (results.some((r) => r.orderNo === order.orderNo)) return // 一单只出一笔改土结果
  results.push({
    orderNo: order.orderNo,
    restoreId: order.restoreId,
    treeCode: order.treeCode,
    layer: order.layer,
    source,
    reading,
    threshold: order.threshold,
    conclusion: order.conclusion,
    closedAt: order.closedAt ?? new Date().toISOString(),
  })
  saveResults(results)
}

// 办结后回写原改土验收：追加该层验收意见；同一验收单下还有未办结的层时保持待核，
// 全部办结才把复壮方案标成已确认。已签认过的复壮记录永不动它。
function syncRestoreAcceptance(order: RetestOrder): void {
  const restores = listRows('restore')
  const index = restores.findIndex((r: EntryRow) => Number(r.id) === Number(order.restoreId))
  if (index < 0) return
  const restore = restores[index]
  if (restore.status === '已确认') return
  const note = `【${order.layer}复测单${order.orderNo}】${order.conclusion}`
  const opinion = String(restore['验收意见'] ?? '')
  const stillOpen = loadOrders().some((o) => o.restoreId === order.restoreId && o.status !== '已办结')
  const updated: EntryRow = {
    ...restore,
    '验收意见': opinion ? `${opinion}；${note}` : note,
    ...(stillOpen ? {} : { status: '已确认', pending: false }),
  }
  const next = [...restores]
  next[index] = updated
  saveRows('restore', next)
}
