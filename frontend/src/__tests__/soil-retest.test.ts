import { describe, it, expect, beforeEach } from 'vitest'
import { listRows, resetRows, saveRows } from '@/data/local-store'
import { moduleMeta } from '@/api/local-service'
import {
  judgeSampleBasis,
  openRetestOrder,
  submitCalibration,
  confirmByResample,
  retestTodos,
  findOrder,
  layerCases,
  canUseAsBasis,
  listImprovementResults,
  resetRetestStore,
} from '@/business'
import type { CalibrationProof } from '@/business'

// 场景：树12浅层旧读数5.4低于复测门槛5.8，深层6.8低于深层门槛7.0；
// 实验室已签校准值6.1，独立校准服务时好时坏。
const TREE = 'TREE-012'
const SHALLOW_SOIL_ID = 3 // 浅层 pH 5.4 / 门槛 5.8 / 已确认
const DEEP_SOIL_ID = 4 // 深层 pH 6.8 / 门槛 7.0 / 已确认
const PENDING_RESTORE_ID = 2 // 原改土验收（待确认）
const SIGNED_RESTORE_ID = 3 // 已用旧读数签过的复壮记录

const signedShallowProof: CalibrationProof = {
  fileId: 'CAL-610-S',
  layer: '浅层',
  value: 6.1,
  status: '已签',
  verifiable: true,
}
const draftShallowProof: CalibrationProof = {
  fileId: 'CAL-612-A',
  layer: '浅层',
  value: 6.1,
  status: '草稿',
  verifiable: false,
}
const signedDeepProof: CalibrationProof = {
  fileId: 'CAL-720-D',
  layer: '深层',
  value: 7.2,
  status: '已签',
  verifiable: true,
}

function restoreRow(id: number) {
  return listRows('restore').find((r) => Number(r.id) === id)!
}

beforeEach(() => {
  resetRows('soil')
  resetRows('restore')
  resetRetestStore()
})

describe('土壤检测新增土样深度与复测阈值', () => {
  it('土壤模块登记了土样深度和复测阈值字段', () => {
    const meta = moduleMeta('soil')
    expect(meta.fields).toContain('土样深度')
    expect(meta.fields).toContain('复测阈值')
  })

  it('按确认读数判定该层样本能否作为改土依据', () => {
    const shallow = judgeSampleBasis(SHALLOW_SOIL_ID)
    expect(shallow.layer).toBe('浅层')
    expect(shallow.reading).toBe(5.4)
    expect(shallow.threshold).toBe(5.8)
    expect(shallow.needsRetest).toBe(true)
    expect(shallow.canUseAsBasis).toBe(false)

    const deep = judgeSampleBasis(DEEP_SOIL_ID)
    expect(deep.layer).toBe('深层')
    expect(deep.reading).toBe(6.8)
    expect(deep.threshold).toBe(7.0)
    expect(deep.needsRetest).toBe(true)

    const fine = judgeSampleBasis(1) // TREE-001 浅层 6.8 ≥ 5.8
    expect(fine.needsRetest).toBe(false)
    expect(fine.canUseAsBasis).toBe(true)
  })

  it('读数未确认的土样不能参与判定', () => {
    expect(() => judgeSampleBasis(2)).toThrow('尚未确认')
  })

  it('初始状态下树12两层都不能作为改土依据', () => {
    expect(canUseAsBasis(TREE, '浅层')).toBe(false)
    expect(canUseAsBasis(TREE, '深层')).toBe(false)
    expect(canUseAsBasis('TREE-001', '浅层')).toBe(true)
  })
})

describe('从复壮工程开土样复测单', () => {
  it('开单时快照旧读数与复测门槛，之后档案阈值改动不影响该单', () => {
    const result = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    expect(result.ok).toBe(true)
    const order = result.order!
    expect(order.orderNo).toBe('RT-TREE-012-S-01')
    expect(order.status).toBe('待复测')
    expect(order.oldReading).toBe(5.4)
    expect(order.threshold).toBe(5.8)
    expect(order.restoreId).toBe(PENDING_RESTORE_ID)

    // 档案里该层阈值被改到 9.9，已开的单仍按开单时的 5.8 办
    saveRows(
      'soil',
      listRows('soil').map((r) => (Number(r.id) === SHALLOW_SOIL_ID ? { ...r, '复测阈值': '9.9' } : r)),
    )
    expect(findOrder(order.orderNo)!.threshold).toBe(5.8)
  })

  it('已开始的复测不重复开单', () => {
    const first = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    const second = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    expect(second.existing).toBe(true)
    expect(second.order!.orderNo).toBe(first.order!.orderNo)
    expect(retestTodos()).toHaveLength(1)
  })

  it('已经用旧读数签过的复壮记录保持当时的阈值和原结论，不再开单', () => {
    const result = openRetestOrder({ restoreId: SIGNED_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('保持原结论')
    expect(retestTodos()).toHaveLength(0)
  })

  it('土样与复壮方案树木编号不一致不能开单', () => {
    const result = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: 1 })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('树木编号不一致')
  })

  it('确认读数已达门槛的层无需复测', () => {
    const soils = listRows('soil')
    saveRows('soil', [
      ...soils,
      {
        id: 5,
        status: '已确认',
        pending: false,
        abnormal: false,
        '树木编号': TREE,
        '检测日期': '2025-09-01',
        '土样深度': '浅层',
        'pH值': '6.5',
        '复测阈值': '5.8',
        '有机质': '2.4%',
        '含水率': '16.0%',
        '紧实度': '适中',
        '检测员': '张土壤',
      },
    ])
    const result = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: 5 })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('无需复测')
  })
})

describe('校准签认办结浅层核验', () => {
  it('完整的浅层已签证明可办结，原改土验收随之完成', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    const result = submitCalibration(order!.orderNo, signedShallowProof)
    expect(result.ok).toBe(true)
    expect(result.order!.status).toBe('已办结')
    expect(result.order!.conclusion).toContain('6.1')
    expect(canUseAsBasis(TREE, '浅层')).toBe(true)
    // 没有遗留复测待办
    expect(retestTodos()).toHaveLength(0)
    // 原改土验收完成
    const restore = restoreRow(PENDING_RESTORE_ID)
    expect(restore.status).toBe('已确认')
    expect(String(restore['验收意见'])).toContain('RT-TREE-012-S-01')
    expect(String(restore['验收意见'])).toContain('6.1')
    // 只开一笔改土结果
    const results = listImprovementResults(TREE)
    expect(results).toHaveLength(1)
    expect(results[0].source).toBe('CAL-610-S')
  })

  it('只有草稿的证明不能放行，留下真实复测待办', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    // 未核准录入的 6.1（草稿）也不能放行
    const result = submitCalibration(order!.orderNo, draftShallowProof)
    expect(result.ok).toBe(true)
    expect(result.order!.status).toBe('待样本恢复')
    expect(result.order!.conclusion).toContain('草稿')
    expect(canUseAsBasis(TREE, '浅层')).toBe(false)
    // 原验收待核
    expect(restoreRow(PENDING_RESTORE_ID).status).toBe('待确认')
    // 存在真实复测待办
    const todos = retestTodos(TREE)
    expect(todos).toHaveLength(1)
    expect(todos[0].orderNo).toBe(order!.orderNo)
    expect(todos[0].status).toBe('待样本恢复')
    expect(listImprovementResults(TREE)).toHaveLength(0)
  })

  it('独立校准服务暂时查不到时留下待核，服务恢复后凭同一文件办结', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    // 手机提交原改土验收，但暂时查不到独立校准服务：已签 6.1 不可独立核验
    const unavailable = submitCalibration(order!.orderNo, { ...signedShallowProof, verifiable: false })
    expect(unavailable.order!.status).toBe('待样本恢复')
    expect(unavailable.order!.conclusion).toContain('不可独立核验')
    expect(retestTodos(TREE)).toHaveLength(1)

    // 服务恢复：同一校准文件补全独立核验，凭可独立核验的校准签认结束这次浅层核验
    const resolved = submitCalibration(order!.orderNo, signedShallowProof)
    expect(resolved.order!.status).toBe('已办结')
    expect(canUseAsBasis(TREE, '浅层')).toBe(true)
    // 仍是同一笔单、同一笔改土结果，没有因冲突多开
    expect(retestTodos(TREE)).toHaveLength(0)
    expect(listImprovementResults(TREE)).toHaveLength(1)
    expect(restoreRow(PENDING_RESTORE_ID).status).toBe('已确认')
  })

  it('深层证明不能拿来办结浅层办件', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    const result = submitCalibration(order!.orderNo, signedDeepProof)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('已核深层不等于已核浅层')
    expect(findOrder(order!.orderNo)!.status).toBe('待复测')
    expect(canUseAsBasis(TREE, '浅层')).toBe(false)
  })
})

describe('同一校准文件重送的幂等性', () => {
  it('办结后重送同一文件不再开超限记录和改土结果', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    submitCalibration(order!.orderNo, signedShallowProof)
    const again = submitCalibration(order!.orderNo, signedShallowProof)
    expect(again.duplicated).toBe(true)
    expect(again.message).toContain('重送')
    expect(findOrder(order!.orderNo)!.status).toBe('已办结')
    expect(listImprovementResults(TREE)).toHaveLength(1)
    expect(retestTodos(TREE)).toHaveLength(0)
  })

  it('待核期间原样重送同一草稿证明不改变办件状态', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    submitCalibration(order!.orderNo, draftShallowProof)
    const again = submitCalibration(order!.orderNo, draftShallowProof)
    expect(again.duplicated).toBe(true)
    const current = findOrder(order!.orderNo)!
    expect(current.status).toBe('待样本恢复')
    expect(current.proofs).toHaveLength(1)
    expect(listImprovementResults(TREE)).toHaveLength(0)
  })
})

describe('弱网退出后凭原号找回', () => {
  it('办到一半的浅层办件可从原号找回继续办', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    submitCalibration(order!.orderNo, draftShallowProof)
    // 弱网退出后重进：模块不保留内存态，仅凭原号从持久化数据找回该次浅层办理
    const recovered = findOrder(order!.orderNo)
    expect(recovered).toBeDefined()
    expect(recovered!.orderNo).toBe('RT-TREE-012-S-01')
    expect(recovered!.layer).toBe('浅层')
    expect(recovered!.status).toBe('待样本恢复')
    expect(recovered!.proofs).toHaveLength(1)
    expect(recovered!.threshold).toBe(5.8)
    // 找回后可继续办结
    const resolved = submitCalibration(recovered!.orderNo, signedShallowProof)
    expect(resolved.order!.status).toBe('已办结')
  })
})

describe('历史签认记录不受新流程影响', () => {
  it('已用旧读数签过的复壮记录保持当时的阈值和原结论', () => {
    const before = restoreRow(SIGNED_RESTORE_ID)
    // 完整走一遍浅层复测办结流程
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    submitCalibration(order!.orderNo, signedShallowProof)
    const after = restoreRow(SIGNED_RESTORE_ID)
    expect(after.status).toBe(before.status)
    expect(after['验收意见']).toBe(before['验收意见'])
    expect(String(after['验收意见'])).toContain('门槛5.2')
  })
})

describe('两台手机分层办理互不取消', () => {
  it('另一台手机提交已签深层对照后，浅层办件等待期间不被取消', () => {
    // 本机：从原改土验收开出浅层复测单
    const shallow = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID }).order!
    // 同一棵树深层也开了办件（深层 6.8 低于深层门槛 7.0）
    const deep = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: DEEP_SOIL_ID }).order!
    expect(deep.orderNo).toBe('RT-TREE-012-D-01')

    // 另一台手机：提交已签的深层对照（深层校准值 7.2，可独立核验）
    const deepResult = submitCalibration(deep.orderNo, signedDeepProof)
    expect(deepResult.order!.status).toBe('已办结')

    // 本机再进入浅层验收：浅层办件仍在等待，没有被深层办结取消
    const shallowNow = findOrder(shallow.orderNo)!
    expect(shallowNow.status).toBe('待复测')
    const todoNos = retestTodos(TREE).map((t) => t.orderNo)
    expect(todoNos).toContain(shallow.orderNo)
    expect(todoNos).not.toContain(deep.orderNo)

    // 已核深层不等于已核浅层
    expect(canUseAsBasis(TREE, '深层')).toBe(true)
    expect(canUseAsBasis(TREE, '浅层')).toBe(false)

    // 等待期间验收单整体仍未办结
    expect(restoreRow(PENDING_RESTORE_ID).status).toBe('待确认')

    // 本机办结浅层后，深层办件保持已办结，不被浅层取消
    submitCalibration(shallow.orderNo, signedShallowProof)
    const cases = layerCases(TREE)
    expect(cases.shallow!.status).toBe('已办结')
    expect(cases.deep!.status).toBe('已办结')
    expect(restoreRow(PENDING_RESTORE_ID).status).toBe('已确认')
    expect(listImprovementResults(TREE)).toHaveLength(2)
  })
})

describe('样本源恢复以后再核', () => {
  it('留下待核的办件可凭恢复后的复测读数办结', () => {
    const { order } = openRetestOrder({ restoreId: PENDING_RESTORE_ID, soilId: SHALLOW_SOIL_ID })
    submitCalibration(order!.orderNo, draftShallowProof)
    expect(findOrder(order!.orderNo)!.status).toBe('待样本恢复')

    // 读数仍不达标：继续留待再核
    const low = confirmByResample(order!.orderNo, 5.6)
    expect(low.order!.status).toBe('待样本恢复')
    expect(retestTodos(TREE)).toHaveLength(1)

    // 样本源恢复后复测读数达到门槛：办结
    const done = confirmByResample(order!.orderNo, 6.3)
    expect(done.order!.status).toBe('已办结')
    expect(canUseAsBasis(TREE, '浅层')).toBe(true)
    expect(retestTodos(TREE)).toHaveLength(0)
    expect(restoreRow(PENDING_RESTORE_ID).status).toBe('已确认')
    const results = listImprovementResults(TREE)
    expect(results).toHaveLength(1)
    expect(results[0].source).toBe('复测读数')
  })
})
