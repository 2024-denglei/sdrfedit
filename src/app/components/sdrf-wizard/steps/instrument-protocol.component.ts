import { newWizardId } from '../../../core/utils/wizard-id';
import { Component, Input, ElementRef, viewChild, inject, signal, computed, ChangeDetectionStrategy, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { WizardStateService } from '../../../core/services/wizard-state.service';
import type { ProtocolChoice, ProtocolValue } from '../../../core/models/wizard';
import type { TemplateColumn } from '../../../core/models/template';
import { ProtocolValueComponent } from './protocol-value.component';
import { TemplateService } from '../../../core/services/template.service';
import { PROTOCOL_COLUMNS, protocolColumns, protocolField, protocolChoiceForFile, protocolValueLabel, protocolValueError,
  protocolFieldError, addProtocolChoice, assignProtocolChoice, removeProtocolChoice, serializeProtocolValue } from '../../../core/utils/protocol-fields';

@Component({
  selector: 'wizard-instrument-protocol',
  standalone: true,
  imports: [CommonModule, FormsModule, ProtocolValueComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="question-region" aria-labelledby="protocol-question">
      <header class="question-header">
        <span class="question-number" aria-hidden="true">1</span>
        <div class="question-heading">
          <h3 id="protocol-question">What instrument and parameters were used?</h3>
          <p class="step-description">Add the values present in your study, then select raw files and assign their values. The first value applies to all files. Use All files to apply a value to every file.</p>
        </div>
        <span class="question-badge">Required</span>
      </header>
      <div class="question-body">
        <p class="section-status" aria-live="polite">{{ completionSummary() }}</p>
        @for (group of groups; track group.key) {
          @if (columnsFor(group.key).length) {
            <section class="column-section">
              @if (group.key === 'required') {
                <h4 class="section-title"><span class="badge required">Required</span><span class="count">{{ columnsFor(group.key).length }}</span></h4>
              } @else {
                <button type="button" class="section-toggle" [attr.aria-expanded]="expandedGroups().has(group.key)" (click)="toggleGroup(group.key)">
                  <span class="badge" [class.recommended]="group.key === 'recommended'" [class.optional]="group.key === 'optional'">{{ group.label }}</span>
                  <span class="count">{{ columnsFor(group.key).length }}</span><span class="chevron">{{ expandedGroups().has(group.key) ? '−' : '+' }}</span>
                </button>
              }
              @if (group.key === 'required' || expandedGroups().has(group.key)) {
                @for (column of columnsFor(group.key); track column.name) {
                  <section class="attribute-row" [attr.data-column]="column.name">
                    <button type="button" class="attribute-summary" [attr.aria-expanded]="editingColumn() === column.name" (click)="openEditor(column.name)">
                      <strong>{{ title(column) }} @if (column.requirement === 'required') { <span class="req">*</span> }</strong>
                      <span class="attribute-value">{{ summaryValues(column.name) }}<small [class.incomplete]="!!fieldError(column)">{{ assignmentSummary(column.name) }}</small></span>
                      <span class="edit-label">{{ editingColumn() === column.name ? 'Close' : field(column.name).choices.length ? 'Edit' : 'Set value' }}</span>
                    </button>
                    @if (editingColumn() === column.name) {
                      <div class="attribute-editor">
                        <div class="attribute-editor-scroll" role="region" [attr.aria-label]="title(column) + ' settings'" tabindex="0">
                        <p class="help-text">{{ column.description || 'Add the values used in your study and assign each value to raw files.' }}</p>
                        @if (column.name === modificationColumn) {
                          <p class="help-text">Each value is a complete modification set. Add all modifications used together to the same set.</p>
                        }
                        @for (choice of field(column.name).choices; track choice.id) {
                          <div class="assignment-value-row">
                            <div class="assignment-value-label"><strong>{{ valueLabel(choice.value) }}</strong>
                              @if (ontologyId(choice.value)) { <span class="ontology-id">{{ ontologyId(choice.value) }}</span> }
                              <small [class.assignment-hint]="countAssignments(column.name, choice.id) === 0" aria-live="polite">
                                @if (countAssignments(column.name, choice.id) === 0) { Choose files or apply to all. }
                                @else { {{ countAssignments(column.name, choice.id) }} raw files assigned }
                              </small>
                            </div>
                            <div class="value-actions">
                              <button type="button" class="editor-button" [class.assignment-next]="fileNames().length > 0 && countAssignments(column.name, choice.id) === fileNames().length" [attr.aria-pressed]="fileNames().length > 0 && countAssignments(column.name, choice.id) === fileNames().length" [attr.title]="'Assign ' + valueLabel(choice.value) + ' to all raw files'" (click)="assignAll(column.name, choice.id)">All files</button>
                              <button type="button" class="editor-button" [class.assignment-next]="countAssignments(column.name, choice.id) === 0" (click)="openFilePicker(column.name, choice)">Select files</button>
                              <button type="button" class="editor-button remove" [attr.aria-label]="'Remove ' + valueLabel(choice.value)" (click)="removeValue(column.name, choice.id)">×</button>
                            </div>
                          </div>
                        }
                        @if (valueEditorOpen()) {
                          <div class="candidate-editor">
                            <h4>{{ column.name === modificationColumn ? 'Add a modification set' : 'Add a value' }}</h4>
                            <wizard-protocol-value [columnName]="column.name" [value]="draftValue()" (valueChange)="updateDraft($event)" (valueCommit)="saveValue(column)" />
                            @if (draftError()) { <p class="error" role="alert">{{ draftError() }}</p> }
                            @if (checkingValue()) { <p class="help-text" role="status">Checking value against template rules…</p> }
                            @if (column.name === modificationColumn && activeSetId()) {
                              <p class="help-text" role="status">Changes saved automatically to this modification set.</p>
                              <button type="button" class="editor-button" (click)="addValue(column.name)">+ Add another modification set</button>
                            }
                          </div>
                        } @else {
                          <button type="button" class="editor-button add-value" (click)="addValue(column.name)">+ {{ column.name === modificationColumn ? 'Add modification set' : 'Add value' }}</button>
                        }
                        @for (warning of valueWarnings(); track $index) { <p role="status">Warning: {{ warning }}</p> }
                        @if (fieldError(column)) { <p class="error" role="status">{{ fieldError(column) }}</p> }
                        </div>
                        <div class="editor-footer attribute-editor-actions"><span class="impact-message" aria-live="polite">{{ assignmentSummary(column.name) }}.</span><span class="help-text">Changes saved automatically</span></div>
                      </div>
                    }
                  </section>
                }
              }
            </section>
          }
        }
        @if (!wizardState.isStep5Valid()) {
          <p class="validation-message" role="status">Complete required values and assign every raw file for each field you use.</p>
        }
      </div>
    </section>

    <dialog #filePicker class="file-picker" aria-labelledby="file-picker-title" (cancel)="closeFilePicker()" (close)="stopDrag()">
      <div class="picker-heading"><div><h3 id="file-picker-title">Select raw files</h3><p>{{ pickerValueLabel() }}</p></div>
        <button type="button" class="editor-button" aria-label="Close file selection" (click)="closeFilePicker()">×</button>
      </div>
      <div class="picker-controls">
        <label class="visually-hidden" for="protocol-file-search">Search raw files</label>
        <input id="protocol-file-search" class="form-input" type="search" placeholder="Search raw file names…" [ngModel]="fileSearch()" (ngModelChange)="fileSearch.set($event)" />
        <div class="mode-buttons">
          <button type="button" class="editor-button" (click)="selectFiles('all')">{{ fileSearch() ? 'All available matches' : 'All available' }}</button>
          <button type="button" class="editor-button" (click)="selectFiles('missing')">Unassigned</button>
          <button type="button" class="editor-button" (click)="selectFiles('none')">Clear</button>
          <span class="selection-count" aria-live="polite">{{ selectedFiles().size }} selected</span>
        </div>
        <p class="help-text">Click or drag to select.</p>
      </div>
      <div #fileGrid class="file-tile-grid" role="group" aria-label="Select raw files">
        @for (fileName of filteredFiles(); track fileName; let i = $index) {
          <button type="button" class="editor-button file-tile" [attr.data-file-index]="i" [attr.aria-disabled]="isFileLocked(fileName)" [attr.aria-pressed]="selectedFiles().has(fileName)" (pointerdown)="startDrag($event, i)" (click)="clickFile($event, fileName)">
            <span>{{ fileName }}</span><small>{{ isFileLocked(fileName) ? fileAssignmentLabel(fileName) : selectedFiles().has(fileName) ? '✓ Selected' : 'Unselected' }}</small>
          </button>
        } @empty { <p class="help-text">No matching raw files.</p> }
      </div>
      @if (hasLockedFiles()) { <p class="help-text picker-note">Locked files belong to another value. Deselect them from that value first.</p> }
      <div class="picker-actions editor-footer"><button type="button" class="editor-button" (click)="closeFilePicker()">Cancel</button><button type="button" class="editor-button primary" (click)="applyFileSelection()">Apply selection ({{ selectedFiles().size }})</button></div>
    </dialog>
  `,
  styleUrls: ['./question-regions.css', './protocol-fields.css'],
})
export class InstrumentProtocolComponent implements OnDestroy {
  @Input() aiEnabled = false;
  readonly wizardState = inject(WizardStateService);
  private readonly templates = inject(TemplateService);
  readonly checkingValue = signal(false);
  private valueRequest = 0;
  readonly state = this.wizardState.state;
  readonly columns = computed(() => protocolColumns(this.state()));
  readonly groups = [{ key: 'required', label: 'Required' }, { key: 'recommended', label: 'Recommended' }, { key: 'optional', label: 'Optional' }];
  readonly expandedGroups = signal(new Set<string>());
  readonly editingColumn = signal('');
  readonly valueEditorOpen = signal(false);
  readonly draftValue = signal<ProtocolValue>('');
  readonly draftError = signal('');
  readonly valueWarnings = signal<string[]>([]);
  readonly activeSetId = signal('');
  readonly modificationColumn = PROTOCOL_COLUMNS.modifications;
  readonly valueLabel = protocolValueLabel;
  readonly fileNames = computed(() => [...new Set(this.state().dataFiles.map(file => file.fileName))]);
  readonly completionSummary = computed(() => {
    const required = this.columnsFor('required');
    return `${required.filter(c => !this.fieldError(c)).length} / ${required.length} required attributes filled`;
  });
  readonly pickerColumn = signal('');
  readonly pickerChoiceId = signal('');
  readonly fileSearch = signal('');
  readonly selectedFiles = signal(new Set<string>());
  readonly filteredFiles = computed(() => this.fileNames().filter(name => name.toLowerCase().includes(this.fileSearch().trim().toLowerCase())));
  readonly hasLockedFiles = computed(() => this.fileNames().some(name => this.isFileLocked(name)));
  readonly pickerValueLabel = computed(() => {
    const choice = this.field(this.pickerColumn()).choices.find(c => c.id === this.pickerChoiceId());
    return choice ? this.valueLabel(choice.value) : '';
  });
  private readonly filePicker = viewChild<ElementRef<HTMLDialogElement>>('filePicker');
  private readonly fileGrid = viewChild<ElementRef<HTMLElement>>('fileGrid');
  private drag: { start: number; select: boolean; base: Set<string>; x: number; y: number } | null = null;
  private dragFrame = 0;
  private suppressClick = false;
  columnsFor(requirement: string): TemplateColumn[] { return this.columns().filter(c => c.requirement === requirement); }
  title(column: TemplateColumn): string {
    const label = column.name.match(/^comment\[(.+)\]$/)?.[1] ?? column.name;
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  field(name: string) { return protocolField(this.state(), name); }
  fieldError(column: TemplateColumn): string { return protocolFieldError(this.state(), column); }
  summaryValues(name: string): string { return this.field(name).choices.map(c => this.valueLabel(c.value)).join(' · ') || 'Not set'; }
  ontologyId(value: ProtocolValue): string { return typeof value === 'object' && !Array.isArray(value) ? ('id' in value ? value.id : value.msAccession) : ''; }
  assignmentSummary(name: string): string {
    const field = this.field(name), files = this.fileNames();
    if (!field.choices.length) return 'No values added';
    const assigned = files.map(file => protocolChoiceForFile(field, file)?.id);
    if (assigned.length && assigned.every(id => !!id && id === assigned[0])) return `Same for all ${files.length} raw files`;
    if (!files.length && field.allChoiceId) return 'Applies to all raw files';
    return `${assigned.filter(Boolean).length} / ${files.length} raw files assigned`;
  }
  countAssignments(name: string, id: string): number { return this.fileNames().filter(file => protocolChoiceForFile(this.field(name), file)?.id === id).length; }
  toggleGroup(key: string): void { this.expandedGroups.update(groups => { const next = new Set(groups); next.has(key) ? next.delete(key) : next.add(key); return next; }); }
  openEditor(name: string): void {
    this.closeFilePicker();
    this.closeValueEditor(); this.valueWarnings.set([]);
    this.editingColumn.set(this.editingColumn() === name ? '' : name);
    if (this.editingColumn() && !this.field(name).choices.length) this.addValue(name);
  }
  addValue(name: string): void {
    this.activeSetId.set('');
    this.draftValue.set(name === this.modificationColumn ? [] : ''); this.draftError.set(''); this.valueEditorOpen.set(true);
  }
  updateDraft(value: ProtocolValue): void { this.draftValue.set(value); this.draftError.set(''); }
  closeValueEditor(): void { this.valueRequest++; this.checkingValue.set(false); this.valueEditorOpen.set(false); this.activeSetId.set(''); this.draftError.set(''); }
  async saveValue(column: TemplateColumn): Promise<void> {
    const value = this.draftValue(), isSet = column.name === this.modificationColumn;
    let field = this.field(column.name);
    const activeId = isSet ? this.activeSetId() : '';
    // Removing the last modification removes the saved set as well.
    if (isSet && Array.isArray(value) && !value.length && activeId) {
      this.wizardState.setProtocolField(column.name, removeProtocolChoice(field, activeId));
      this.activeSetId.set('');
      return;
    }
    const error = protocolValueError(column, value);
    if (error) { this.draftError.set(error); return; }
    const request = ++this.valueRequest, snapshot = this.state(), serialized = JSON.stringify(value);
    this.checkingValue.set(true); this.valueWarnings.set([]);
    const warnings: string[] = [];
    try {
      if (!snapshot.templateSnapshotId) throw new Error('Resolve templates before adding values.');
      for (let index = 0; index < (Array.isArray(value) ? value.length : 1); index++) {
        const check = await this.templates.checkAttribute(snapshot.templateSnapshotId, snapshot.selectedTemplates || [], column.name, serializeProtocolValue(value, index));
        warnings.push(...(check.warnings || []));
        if (check.status !== 'valid') throw new Error(`${check.status === 'incomplete' ? 'Not yet verified: ' : ''}${check.message || 'Value does not satisfy the template.'}`);
      }
    } catch (error) {
      if (request === this.valueRequest) this.draftError.set(error instanceof Error ? error.message : 'Could not verify value.');
      return;
    } finally { if (request === this.valueRequest) this.checkingValue.set(false); }
    if (request !== this.valueRequest || this.editingColumn() !== column.name || JSON.stringify(this.draftValue()) !== serialized) return;
    if (this.state() !== snapshot) { this.draftError.set('The wizard changed during validation. Save the value again.'); return; }
    this.valueWarnings.set(warnings);
    field = this.field(column.name);
    if (activeId && !field.choices.some(choice => choice.id === activeId)) return;
    if (field.choices.some(c => c.id !== activeId && JSON.stringify(c.value) === JSON.stringify(value))) {
      this.draftError.set('This value is already in the list. Select files for the existing value.'); return;
    }
    const id = activeId || newWizardId();
    this.wizardState.setProtocolField(column.name, activeId
      ? { ...field, choices: field.choices.map(choice => choice.id === activeId ? { ...choice, value: structuredClone(value) } : choice) }
      : addProtocolChoice(field, { id, value: structuredClone(value) }, this.fileNames()));
    if (isSet) this.activeSetId.set(id);
    else this.closeValueEditor();
  }
  removeValue(name: string, id: string): void {
    this.wizardState.setProtocolField(name, removeProtocolChoice(this.field(name), id));
    if (this.activeSetId() === id) { this.activeSetId.set(''); this.closeValueEditor(); }
    if (!this.field(name).choices.length) this.addValue(name);
  }
  assignAll(name: string, id: string): void {
    this.wizardState.setProtocolField(name, assignProtocolChoice(this.field(name), id, this.fileNames(), new Set(), true));
  }
  openFilePicker(name: string, choice: ProtocolChoice): void {
    this.pickerColumn.set(name); this.pickerChoiceId.set(choice.id); this.fileSearch.set('');
    this.selectedFiles.set(new Set(this.fileNames().filter(file => protocolChoiceForFile(this.field(name), file)?.id === choice.id)));
    this.filePicker()?.nativeElement.showModal();
    const grid = this.fileGrid()?.nativeElement; if (grid) grid.scrollTop = 0;
  }
  closeFilePicker(): void { this.stopDrag(); this.filePicker()?.nativeElement.close(); }
  isFileLocked(name: string): boolean {
    const choice = protocolChoiceForFile(this.field(this.pickerColumn()), name);
    return !!choice && choice.id !== this.pickerChoiceId();
  }
  clickFile(event: MouseEvent, name: string): void {
    if (this.isFileLocked(name) || (event.detail > 0 && this.suppressClick)) return;
    this.selectedFiles.update(files => { const next = new Set(files); next.has(name) ? next.delete(name) : next.add(name); return next; });
  }
  startDrag(event: PointerEvent, index: number): void {
    this.suppressClick = false;
    const name = this.filteredFiles()[index];
    if (event.button !== 0 || event.pointerType === 'touch' || !name || this.isFileLocked(name)) return;
    event.preventDefault(); (event.currentTarget as HTMLElement).focus(); this.suppressClick = true;
    this.drag = { start: index, select: !this.selectedFiles().has(name), base: new Set(this.selectedFiles()), x: event.clientX, y: event.clientY };
    this.paintDrag(index);
    document.addEventListener('pointermove', this.moveDrag);
    document.addEventListener('pointerup', this.stopDrag);
    document.addEventListener('pointercancel', this.stopDrag);
    window.addEventListener('blur', this.stopDrag);
    this.dragFrame = requestAnimationFrame(this.scrollDrag);
  }
  private paintDrag(index: number): void {
    const drag = this.drag; if (!drag) return;
    const next = new Set(drag.base), files = this.filteredFiles();
    for (let i = Math.min(drag.start, index); i <= Math.max(drag.start, index); i++) {
      const name = files[i];
      if (name && !this.isFileLocked(name)) { if (drag.select) next.add(name); else next.delete(name); }
    }
    this.selectedFiles.set(next);
  }
  private readonly moveDrag = (event: PointerEvent): void => {
    if (!this.drag) return;
    this.drag.x = event.clientX; this.drag.y = event.clientY;
    this.hitDrag(event.clientX, event.clientY);
  };
  private hitDrag(x: number, y: number): void {
    const grid = this.fileGrid()?.nativeElement;
    const tile = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-file-index]');
    if (tile && grid?.contains(tile)) this.paintDrag(Number(tile.dataset['fileIndex']));
  }
  private readonly scrollDrag = (): void => {
    const drag = this.drag, grid = this.fileGrid()?.nativeElement; if (!drag || !grid) return;
    const rect = grid.getBoundingClientRect();
    if (drag.x >= rect.left && drag.x <= rect.right) {
      const speed = drag.y > rect.bottom - 32 ? 10 : drag.y < rect.top + 32 ? -10 : 0;
      if (speed) { grid.scrollTop += speed; this.hitDrag(drag.x, Math.max(rect.top + 8, Math.min(rect.bottom - 8, drag.y))); }
    }
    this.dragFrame = requestAnimationFrame(this.scrollDrag);
  };
  readonly stopDrag = (): void => {
    this.drag = null; cancelAnimationFrame(this.dragFrame);
    document.removeEventListener('pointermove', this.moveDrag);
    document.removeEventListener('pointerup', this.stopDrag);
    document.removeEventListener('pointercancel', this.stopDrag);
    window.removeEventListener('blur', this.stopDrag);
  };
  ngOnDestroy(): void { this.valueRequest++; this.stopDrag(); }
  selectFiles(mode: 'all' | 'missing' | 'none'): void {
    if (mode === 'none') { this.selectedFiles.set(new Set()); return; }
    const next = new Set(this.selectedFiles());
    for (const name of this.filteredFiles()) if (!this.isFileLocked(name) && (mode === 'all' || !protocolChoiceForFile(this.field(this.pickerColumn()), name))) next.add(name);
    this.selectedFiles.set(next);
  }
  fileAssignmentLabel(name: string): string {
    const choice = protocolChoiceForFile(this.field(this.pickerColumn()), name);
    return choice ? `Locked · ${this.valueLabel(choice.value)}` : 'Unassigned';
  }
  applyFileSelection(): void {
    const name = this.pickerColumn();
    if (!this.field(name).choices.some(choice => choice.id === this.pickerChoiceId())) { this.closeFilePicker(); return; }
    const selected = new Set([...this.selectedFiles()].filter(file => !this.isFileLocked(file)));
    this.wizardState.setProtocolField(name, assignProtocolChoice(this.field(name), this.pickerChoiceId(), this.fileNames(), selected));
    this.closeFilePicker();
  }
}
