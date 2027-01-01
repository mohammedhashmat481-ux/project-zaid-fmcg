import { createPgModel, FieldMapping } from './PgModel';

export interface IBranch {
  _id?: string;
  id?: string;
  organizationId: string;
  name: string;
  code: string;
  subdomain?: string | null;
  isMainBranch: boolean;
  isActive: boolean;
  branchAdminId?: string | null;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  postalCode?: string;
  phone?: string;
  email?: string;
  metadata?: Record<string, any>;
  createdBy?: string | null;
  updatedBy?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const mappings: FieldMapping[] = [
  { dbColumn: 'id', jsField: 'id' },
  { dbColumn: 'organization_id', jsField: 'organizationId' },
  { dbColumn: 'name', jsField: 'name' },
  { dbColumn: 'code', jsField: 'code' },
  { dbColumn: 'subdomain', jsField: 'subdomain' },
  { dbColumn: 'is_main_branch', jsField: 'isMainBranch' },
  { dbColumn: 'is_active', jsField: 'isActive' },
  { dbColumn: 'branch_admin_id', jsField: 'branchAdminId' },
  { dbColumn: 'address', jsField: 'address' },
  { dbColumn: 'city', jsField: 'city' },
  { dbColumn: 'state', jsField: 'state' },
  { dbColumn: 'country', jsField: 'country' },
  { dbColumn: 'postal_code', jsField: 'postalCode' },
  { dbColumn: 'phone', jsField: 'phone' },
  { dbColumn: 'email', jsField: 'email' },
  { dbColumn: 'metadata', jsField: 'metadata', isJson: true },
  { dbColumn: 'created_by', jsField: 'createdBy' },
  { dbColumn: 'updated_by', jsField: 'updatedBy' },
  { dbColumn: 'created_at', jsField: 'createdAt' },
  { dbColumn: 'updated_at', jsField: 'updatedAt' }
];

const BranchModel = createPgModel('branches', mappings);
export default BranchModel;
