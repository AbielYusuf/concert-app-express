export type Role = 'customer' | 'admin';
export type UserRole = Role;

export type AuthUser = {
  id: bigint;
  name: string;
  email: string;
  role: UserRole;
};

export type StoredUser = AuthUser & {
  passwordHash: string;
  deletedAt: Date | null;
};

export interface UserRepository {
  findByEmail(email: string): Promise<StoredUser | null>;
  findById(id: bigint): Promise<StoredUser | null>;
  countByEmail(email: string): Promise<number>;
  create(input: { name: string; email: string; passwordHash: string; role: UserRole }): Promise<StoredUser>;
  updateProfile?(id: bigint, input: { name: string; email: string }): Promise<StoredUser | null>;
  updatePassword?(id: bigint, passwordHash: string): Promise<boolean>;
}

export function publicUser(user: AuthUser): { id: number; name: string; email: string; role: UserRole } {
  return { id: Number(user.id), name: user.name, email: user.email, role: user.role };
}
