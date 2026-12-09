import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CategorySheet from './CategorySheet.svelte'
import { CATEGORY_IDS, CATEGORY_LABELS } from '../lib/categories'

afterEach(cleanup)

describe('CategorySheet', () => {
  it('is titled like the "Tyypit" chip that opens it', () => {
    render(CategorySheet, { selected: ['fpv_1_5'], onChange: vi.fn(), onClose: vi.fn() })
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Lennokkityypit')
  })
  it('lists 13 categories in canonical order under SIL16 and Avoin', () => {
    render(CategorySheet, { selected: ['fpv_1_5'], onChange: vi.fn(), onClose: vi.fn() })
    const boxes = screen.getAllByRole('checkbox')
    expect(boxes).toHaveLength(13)
    // Open first, then SIL16 (each group in canonical order)
    const isOpen = (id: string) => /^a\d_/.test(id)
    const order = [...CATEGORY_IDS.filter(isOpen), ...CATEGORY_IDS.filter((id) => !isOpen(id))]
    expect(boxes.map((b) => b.closest('label')!.textContent!.trim()))
      .toEqual(order.map((id) => CATEGORY_LABELS[id]))
    const heads = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(heads).toEqual(['Avoin', 'SIL16'])
  })

  it('ticks the selected ones', () => {
    render(CategorySheet, { selected: ['fpv_1_5', 'a2_c2'], onChange: vi.fn(), onClose: vi.fn() })
    const on = screen.getAllByRole('checkbox').filter((b) => (b as HTMLInputElement).checked)
    expect(on).toHaveLength(2)
  })

  it('changes call onChange with canonical order', async () => {
    const onChange = vi.fn()
    render(CategorySheet, { selected: ['rc_1_5'], onChange, onClose: vi.fn() })
    await fireEvent.click(screen.getByLabelText(CATEGORY_LABELS.fpv_1_5))
    expect(onChange).toHaveBeenCalledWith(['fpv_1_5', 'rc_1_5'])
  })

  it('the last ticked checkbox is disabled', async () => {
    const onChange = vi.fn()
    render(CategorySheet, { selected: ['rc_1_5'], onChange, onClose: vi.fn() })
    const last = screen.getByLabelText(CATEGORY_LABELS.rc_1_5) as HTMLInputElement
    expect(last.disabled).toBe(true)
    await fireEvent.click(last)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('with two ticked, none is disabled; unticking one calls onChange', async () => {
    const onChange = vi.fn()
    render(CategorySheet, { selected: ['fpv_1_5', 'rc_1_5'], onChange, onClose: vi.fn() })
    expect((screen.getByLabelText(CATEGORY_LABELS.rc_1_5) as HTMLInputElement).disabled).toBe(false)
    await fireEvent.click(screen.getByLabelText(CATEGORY_LABELS.rc_1_5))
    expect(onChange).toHaveBeenCalledWith(['fpv_1_5'])
  })
})
