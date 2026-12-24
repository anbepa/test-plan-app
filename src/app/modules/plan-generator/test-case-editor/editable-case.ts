import { DetailedTestCase } from '@domain/models/hu-data.model';

/** Caso en edición: el editor muestra desplegado uno a la vez. */
export interface EditableCase extends DetailedTestCase {
  isExpanded?: boolean;
}
