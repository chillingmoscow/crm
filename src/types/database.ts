export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  graphql_public: {
    Tables: {
      [_ in never]: never
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      graphql: {
        Args: {
          extensions?: Json
          operationName?: string
          query?: string
          variables?: Json
        }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
  public: {
    Tables: {
      account_files: {
        Row: {
          account_id: string
          id: string
          mime_type: string
          name: string
          size_bytes: number
          storage_path: string
          uploaded_at: string
          uploaded_by: string | null
        }
        Insert: {
          account_id: string
          id?: string
          mime_type: string
          name: string
          size_bytes: number
          storage_path: string
          uploaded_at?: string
          uploaded_by?: string | null
        }
        Update: {
          account_id?: string
          id?: string
          mime_type?: string
          name?: string
          size_bytes?: number
          storage_path?: string
          uploaded_at?: string
          uploaded_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "account_files_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_files_uploaded_by_fkey"
            columns: ["uploaded_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      account_hidden_roles: {
        Row: {
          account_id: string
          hidden_at: string
          hidden_by: string | null
          role_id: string
        }
        Insert: {
          account_id: string
          hidden_at?: string
          hidden_by?: string | null
          role_id: string
        }
        Update: {
          account_id?: string
          hidden_at?: string
          hidden_by?: string | null
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_hidden_roles_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_hidden_roles_hidden_by_fkey"
            columns: ["hidden_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_hidden_roles_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      account_role_permissions: {
        Row: {
          account_id: string
          created_at: string
          granted: boolean
          permission_id: string
          role_id: string
          updated_at: string
        }
        Insert: {
          account_id: string
          created_at?: string
          granted: boolean
          permission_id: string
          role_id: string
          updated_at?: string
        }
        Update: {
          account_id?: string
          created_at?: string
          granted?: boolean
          permission_id?: string
          role_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "account_role_permissions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_role_permissions_permission_id_fkey"
            columns: ["permission_id"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "account_role_permissions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      accounts: {
        Row: {
          ai_enabled: boolean
          amount_rounding_scale: number
          created_at: string
          id: string
          logo_url: string | null
          name: string
          owner_id: string
          timezone: string
        }
        Insert: {
          ai_enabled?: boolean
          amount_rounding_scale?: number
          created_at?: string
          id?: string
          logo_url?: string | null
          name: string
          owner_id: string
          timezone?: string
        }
        Update: {
          ai_enabled?: boolean
          amount_rounding_scale?: number
          created_at?: string
          id?: string
          logo_url?: string | null
          name?: string
          owner_id?: string
          timezone?: string
        }
        Relationships: []
      }
      audit_logs: {
        Row: {
          account_id: string
          action_code: string
          created_at: string
          details: Json
          entity_id: string | null
          entity_type: string
          id: string
          ip_address: unknown
          legal_entity_id: string | null
          user_agent: string | null
          user_id: string | null
          venue_id: string | null
        }
        Insert: {
          account_id: string
          action_code: string
          created_at?: string
          details?: Json
          entity_id?: string | null
          entity_type: string
          id?: string
          ip_address?: unknown
          legal_entity_id?: string | null
          user_agent?: string | null
          user_id?: string | null
          venue_id?: string | null
        }
        Update: {
          account_id?: string
          action_code?: string
          created_at?: string
          details?: Json
          entity_id?: string | null
          entity_type?: string
          id?: string
          ip_address?: unknown
          legal_entity_id?: string | null
          user_agent?: string | null
          user_id?: string | null
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_legal_entity_id_fkey"
            columns: ["legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "audit_logs_venue_id_fkey"
            columns: ["venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_account_groups: {
        Row: {
          account_id: string
          created_at: string
          description: string | null
          id: string
          name: string
          sort_order: number
        }
        Insert: {
          account_id: string
          created_at?: string
          description?: string | null
          id?: string
          name: string
          sort_order?: number
        }
        Update: {
          account_id?: string
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "bank_account_groups_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_account_reconciliations: {
        Row: {
          account_id: string
          balance_date: string
          bank_balance: number
          bank_account_id: string
          calculated_balance: number
          created_at: string
          created_by: string | null
          id: string
          note: string | null
          source: "manual" | "bank"
        }
        Insert: {
          account_id: string
          balance_date: string
          bank_balance: number
          bank_account_id: string
          /** Перезаписывает триггер (миграция 374). */
          calculated_balance?: number
          created_at?: string
          created_by?: string | null
          id?: string
          note?: string | null
          source?: "manual" | "bank"
        }
        Update: {
          account_id?: string
          balance_date?: string
          bank_balance?: number
          bank_account_id?: string
          calculated_balance?: number
          created_at?: string
          created_by?: string | null
          id?: string
          note?: string | null
          source?: "manual" | "bank"
        }
        Relationships: [
          {
            foreignKeyName: "bank_account_reconciliations_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      bank_accounts: {
        Row: {
          account_id: string
          account_number: string | null
          acquiring_percentage: number | null
          balance: number
          bank_name: string | null
          bik: string | null
          card_holder: string | null
          card_number_last4: string | null
          correspondent_account: string | null
          created_at: string
          created_by: string | null
          currency: string
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          group_id: string | null
          id: string
          is_active: boolean
          legal_entity_id: string
          name: string
          type: Database["public"]["Enums"]["bank_account_type_enum"]
          updated_at: string | null
          updated_by: string | null
          venue_id: string | null
        }
        Insert: {
          account_id: string
          account_number?: string | null
          acquiring_percentage?: number | null
          balance?: number
          bank_name?: string | null
          bik?: string | null
          card_holder?: string | null
          card_number_last4?: string | null
          correspondent_account?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          group_id?: string | null
          id?: string
          is_active?: boolean
          legal_entity_id: string
          name: string
          type: Database["public"]["Enums"]["bank_account_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
          venue_id?: string | null
        }
        Update: {
          account_id?: string
          account_number?: string | null
          acquiring_percentage?: number | null
          balance?: number
          bank_name?: string | null
          bik?: string | null
          card_holder?: string | null
          card_number_last4?: string | null
          correspondent_account?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          group_id?: string | null
          id?: string
          is_active?: boolean
          legal_entity_id?: string
          name?: string
          type?: Database["public"]["Enums"]["bank_account_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "bank_accounts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_accounts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_accounts_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_accounts_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "bank_account_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_accounts_legal_entity_tenant_fkey"
            columns: ["account_id", "legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "bank_accounts_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "bank_accounts_venue_tenant_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      counterparties: {
        Row: {
          account_id: string
          address: string | null
          contact_person: string | null
          contacts: Json
          created_at: string
          created_by: string | null
          dadata_synced_at: string | null
          deleted_at: string | null
          deleted_by: string | null
          delivery_weekdays: number[]
          description: string | null
          email: string | null
          group_id: string | null
          id: string
          inn: string | null
          is_active: boolean
          is_supplier: boolean
          status: string
          kpp: string | null
          legal_form: Database["public"]["Enums"]["legal_form_enum"]
          min_order_amount: number | null
          name: string
          ogrn: string | null
          order_weekdays: number[]
          payment_delay_days: number | null
          phone: string | null
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          account_id: string
          address?: string | null
          contact_person?: string | null
          contacts?: Json
          created_at?: string
          created_by?: string | null
          dadata_synced_at?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          delivery_weekdays?: number[]
          description?: string | null
          email?: string | null
          group_id?: string | null
          id?: string
          inn?: string | null
          is_active?: boolean
          is_supplier?: boolean
          status?: string
          kpp?: string | null
          legal_form?: Database["public"]["Enums"]["legal_form_enum"]
          min_order_amount?: number | null
          name: string
          ogrn?: string | null
          order_weekdays?: number[]
          payment_delay_days?: number | null
          phone?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          address?: string | null
          contact_person?: string | null
          contacts?: Json
          created_at?: string
          created_by?: string | null
          dadata_synced_at?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          delivery_weekdays?: number[]
          description?: string | null
          email?: string | null
          group_id?: string | null
          id?: string
          inn?: string | null
          is_active?: boolean
          is_supplier?: boolean
          status?: string
          kpp?: string | null
          legal_form?: Database["public"]["Enums"]["legal_form_enum"]
          min_order_amount?: number | null
          name?: string
          ogrn?: string | null
          order_weekdays?: number[]
          payment_delay_days?: number | null
          phone?: string | null
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "counterparties_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "counterparties_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "counterparties_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "counterparties_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "counterparty_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "counterparties_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      counterparty_attachments: {
        Row: {
          counterparty_id: string
          description: string | null
          document_date: string | null
          document_number: string | null
          document_type: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id: string
        }
        Insert: {
          counterparty_id: string
          description?: string | null
          document_date?: string | null
          document_number?: string | null
          document_type?: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id: string
        }
        Update: {
          counterparty_id?: string
          description?: string | null
          document_date?: string | null
          document_number?: string | null
          document_type?: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "counterparty_attachments_counterparty_id_fkey"
            columns: ["counterparty_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "counterparty_attachments_file_id_fkey"
            columns: ["file_id"]
            isOneToOne: false
            referencedRelation: "account_files"
            referencedColumns: ["id"]
          },
        ]
      }
      counterparty_groups: {
        Row: {
          account_id: string
          created_at: string
          description: string | null
          id: string
          name: string
          sort_order: number
        }
        Insert: {
          account_id: string
          created_at?: string
          description?: string | null
          id?: string
          name: string
          sort_order?: number
        }
        Update: {
          account_id?: string
          created_at?: string
          description?: string | null
          id?: string
          name?: string
          sort_order?: number
        }
        Relationships: [
          {
            foreignKeyName: "counterparty_groups_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      external_entity_links: {
        Row: {
          account_id: string
          created_at: string
          entity_type: string
          external_id: string
          id: string
          local_id: string
          local_table: string
          provider: string
        }
        Insert: {
          account_id: string
          created_at?: string
          entity_type: string
          external_id: string
          id?: string
          local_id: string
          local_table: string
          provider: string
        }
        Update: {
          account_id?: string
          created_at?: string
          entity_type?: string
          external_id?: string
          id?: string
          local_id?: string
          local_table?: string
          provider?: string
        }
        Relationships: [
          {
            foreignKeyName: "external_entity_links_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_categories: {
        Row: {
          account_id: string
          color: string | null
          created_at: string
          created_by: string | null
          description: string | null
          group_id: string | null
          icon: string | null
          id: string
          is_active: boolean
          is_system: boolean
          name: string
          sort_order: number
          type: Database["public"]["Enums"]["finance_category_type_enum"]
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          account_id: string
          color?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          group_id?: string | null
          icon?: string | null
          id?: string
          is_active?: boolean
          is_system?: boolean
          name: string
          sort_order?: number
          type: Database["public"]["Enums"]["finance_category_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          color?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          group_id?: string | null
          icon?: string | null
          id?: string
          is_active?: boolean
          is_system?: boolean
          name?: string
          sort_order?: number
          type?: Database["public"]["Enums"]["finance_category_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "finance_categories_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_categories_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_categories_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "finance_category_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_categories_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_category_groups: {
        Row: {
          account_id: string
          created_at: string
          id: string
          name: string
          sort_order: number
          type: string | null
        }
        Insert: {
          account_id: string
          created_at?: string
          id?: string
          name: string
          sort_order?: number
          type?: string | null
        }
        Update: {
          account_id?: string
          created_at?: string
          id?: string
          name?: string
          sort_order?: number
          type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "finance_category_groups_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      finance_posting_rules: {
        Row: {
          account_id: string
          action_category_id: string | null
          action_counterparty_id: string | null
          action_venue_id: string | null
          conditions: Json
          created_at: string
          created_by: string | null
          enabled: boolean
          id: string
          name: string | null
          position: number
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          account_id: string
          action_category_id?: string | null
          action_counterparty_id?: string | null
          action_venue_id?: string | null
          conditions: Json
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          name?: string | null
          position?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          action_category_id?: string | null
          action_counterparty_id?: string | null
          action_venue_id?: string | null
          conditions?: Json
          created_at?: string
          created_by?: string | null
          enabled?: boolean
          id?: string
          name?: string | null
          position?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "finance_posting_rules_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_posting_rules_category_fkey"
            columns: ["account_id", "action_category_id"]
            isOneToOne: false
            referencedRelation: "finance_categories"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_posting_rules_counterparty_fkey"
            columns: ["account_id", "action_counterparty_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_posting_rules_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_posting_rules_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_posting_rules_venue_fkey"
            columns: ["account_id", "action_venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      finance_recurring_occurrences: {
        Row: {
          account_id: string
          amount: number
          amount_varies: boolean
          bank_account_id: string
          category_id: string | null
          counterparty_id: string | null
          created_at: string
          currency: string
          description: string | null
          due_date: string
          id: string
          legal_entity_id: string
          name: string
          postponed_to: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          template_id: string
          transaction_id: string | null
          type: Database["public"]["Enums"]["transaction_type_enum"]
          venue_id: string | null
        }
        Insert: {
          account_id: string
          amount: number
          amount_varies?: boolean
          bank_account_id: string
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string
          currency?: string
          description?: string | null
          due_date: string
          id?: string
          legal_entity_id: string
          name: string
          postponed_to?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          template_id: string
          transaction_id?: string | null
          type: Database["public"]["Enums"]["transaction_type_enum"]
          venue_id?: string | null
        }
        Update: {
          account_id?: string
          amount?: number
          amount_varies?: boolean
          bank_account_id?: string
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string
          currency?: string
          description?: string | null
          due_date?: string
          id?: string
          legal_entity_id?: string
          name?: string
          postponed_to?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          template_id?: string
          transaction_id?: string | null
          type?: Database["public"]["Enums"]["transaction_type_enum"]
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "finance_recurring_occurrences_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_template_fk"
            columns: ["account_id", "template_id"]
            isOneToOne: false
            referencedRelation: "finance_recurring_templates"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_legal_entity_fk"
            columns: ["account_id", "legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_venue_fk"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_bank_account_fk"
            columns: ["account_id", "bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_category_fk"
            columns: ["account_id", "category_id"]
            isOneToOne: false
            referencedRelation: "finance_categories"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_counterparty_fk"
            columns: ["account_id", "counterparty_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_occurrences_transaction_fk"
            columns: ["account_id", "transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      finance_recurring_templates: {
        Row: {
          account_id: string
          amount: number
          amount_varies: boolean
          archived_at: string | null
          archived_by: string | null
          bank_account_id: string
          category_id: string | null
          counterparty_id: string | null
          created_at: string
          created_by: string | null
          currency: string
          day_of_month: number | null
          description: string | null
          ends_on: string | null
          frequency: string
          id: string
          legal_entity_id: string
          materialize_from: string
          name: string
          paused_at: string | null
          quarter_month: number | null
          source_transaction_id: string | null
          starts_on: string
          type: Database["public"]["Enums"]["transaction_type_enum"]
          updated_at: string | null
          updated_by: string | null
          venue_id: string | null
          weekday: number | null
        }
        Insert: {
          account_id: string
          amount: number
          amount_varies?: boolean
          archived_at?: string | null
          archived_by?: string | null
          bank_account_id: string
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          day_of_month?: number | null
          description?: string | null
          ends_on?: string | null
          frequency: string
          id?: string
          legal_entity_id: string
          materialize_from: string
          name: string
          paused_at?: string | null
          quarter_month?: number | null
          source_transaction_id?: string | null
          starts_on: string
          type: Database["public"]["Enums"]["transaction_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
          venue_id?: string | null
          weekday?: number | null
        }
        Update: {
          account_id?: string
          amount?: number
          amount_varies?: boolean
          archived_at?: string | null
          archived_by?: string | null
          bank_account_id?: string
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          day_of_month?: number | null
          description?: string | null
          ends_on?: string | null
          frequency?: string
          id?: string
          legal_entity_id?: string
          materialize_from?: string
          name?: string
          paused_at?: string | null
          quarter_month?: number | null
          source_transaction_id?: string | null
          starts_on?: string
          type?: Database["public"]["Enums"]["transaction_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
          venue_id?: string | null
          weekday?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "finance_recurring_templates_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_archived_by_fkey"
            columns: ["archived_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_legal_entity_fk"
            columns: ["account_id", "legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_venue_fk"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_bank_account_fk"
            columns: ["account_id", "bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_category_fk"
            columns: ["account_id", "category_id"]
            isOneToOne: false
            referencedRelation: "finance_categories"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_counterparty_fk"
            columns: ["account_id", "counterparty_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "finance_recurring_templates_source_tx_fk"
            columns: ["account_id", "source_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      hall_layouts: {
        Row: {
          canvas_height: number
          canvas_width: number
          hall_id: string
          objects: Json
          updated_at: string
        }
        Insert: {
          canvas_height?: number
          canvas_width?: number
          hall_id: string
          objects?: Json
          updated_at?: string
        }
        Update: {
          canvas_height?: number
          canvas_width?: number
          hall_id?: string
          objects?: Json
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "hall_layouts_hall_id_fkey"
            columns: ["hall_id"]
            isOneToOne: true
            referencedRelation: "venue_halls"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_connections: {
        Row: {
          account_id: string
          backoffice_base_url: string | null
          backoffice_cookie_encrypted: string | null
          backoffice_cookie_fetched_at: string | null
          backoffice_cookie_iv: string | null
          backoffice_cookie_tag: string | null
          backoffice_last_tested_at: string | null
          backoffice_login: string | null
          dish_photos_paused_until: string | null
          backoffice_password_encrypted: string | null
          backoffice_password_iv: string | null
          backoffice_password_tag: string | null
          created_at: string
          created_by: string
          id: string
          last_tested_at: string | null
          login: string
          password_encrypted: string
          password_iv: string
          password_tag: string
          provider: string
          quickresto_bot_employee_external_id: string | null
          quickresto_bot_role_external_id: string | null
          status: string
          updated_at: string
        }
        Insert: {
          account_id: string
          backoffice_base_url?: string | null
          backoffice_cookie_encrypted?: string | null
          backoffice_cookie_fetched_at?: string | null
          backoffice_cookie_iv?: string | null
          backoffice_cookie_tag?: string | null
          backoffice_last_tested_at?: string | null
          backoffice_login?: string | null
          dish_photos_paused_until?: string | null
          backoffice_password_encrypted?: string | null
          backoffice_password_iv?: string | null
          backoffice_password_tag?: string | null
          created_at?: string
          created_by: string
          id?: string
          last_tested_at?: string | null
          login: string
          password_encrypted: string
          password_iv: string
          password_tag: string
          provider: string
          quickresto_bot_employee_external_id?: string | null
          quickresto_bot_role_external_id?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          account_id?: string
          backoffice_base_url?: string | null
          backoffice_cookie_encrypted?: string | null
          backoffice_cookie_fetched_at?: string | null
          backoffice_cookie_iv?: string | null
          backoffice_cookie_tag?: string | null
          backoffice_last_tested_at?: string | null
          backoffice_login?: string | null
          dish_photos_paused_until?: string | null
          backoffice_password_encrypted?: string | null
          backoffice_password_iv?: string | null
          backoffice_password_tag?: string | null
          created_at?: string
          created_by?: string
          id?: string
          last_tested_at?: string | null
          login?: string
          password_encrypted?: string
          password_iv?: string
          password_tag?: string
          provider?: string
          quickresto_bot_employee_external_id?: string | null
          quickresto_bot_role_external_id?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "integration_connections_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "integration_connections_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_external_snapshots: {
        Row: {
          account_id: string
          entity_type: string
          external_id: string
          fetched_at: string
          id: string
          payload: Json
          provider: string
        }
        Insert: {
          account_id: string
          entity_type: string
          external_id: string
          fetched_at?: string
          id?: string
          payload: Json
          provider: string
        }
        Update: {
          account_id?: string
          entity_type?: string
          external_id?: string
          fetched_at?: string
          id?: string
          payload?: Json
          provider?: string
        }
        Relationships: [
          {
            foreignKeyName: "integration_external_snapshots_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      integration_import_runs: {
        Row: {
          account_id: string
          created_by: string
          error_text: string | null
          finished_at: string | null
          id: string
          provider: string
          selected_entities: string[]
          selected_external_venue_ids: string[]
          started_at: string
          status: string
          summary: Json
        }
        Insert: {
          account_id: string
          created_by: string
          error_text?: string | null
          finished_at?: string | null
          id?: string
          provider: string
          selected_entities: string[]
          selected_external_venue_ids?: string[]
          started_at?: string
          status: string
          summary?: Json
        }
        Update: {
          account_id?: string
          created_by?: string
          error_text?: string | null
          finished_at?: string | null
          id?: string
          provider?: string
          selected_entities?: string[]
          selected_external_venue_ids?: string[]
          started_at?: string
          status?: string
          summary?: Json
        }
        Relationships: [
          {
            foreignKeyName: "integration_import_runs_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "integration_import_runs_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      invitations: {
        Row: {
          chat_invites: boolean
          created_at: string
          email: string
          expires_at: string
          id: string
          invited_by: string
          role_id: string
          status: Database["public"]["Enums"]["invitation_status"]
          venue_id: string
        }
        Insert: {
          chat_invites?: boolean
          created_at?: string
          email: string
          expires_at?: string
          id?: string
          invited_by: string
          role_id: string
          status?: Database["public"]["Enums"]["invitation_status"]
          venue_id: string
        }
        Update: {
          chat_invites?: boolean
          created_at?: string
          email?: string
          expires_at?: string
          id?: string
          invited_by?: string
          role_id?: string
          status?: Database["public"]["Enums"]["invitation_status"]
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "invitations_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "invitations_venue_id_fkey"
            columns: ["venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_comments: {
        Row: {
          account_id: string
          author_id: string
          body: Json
          created_at: string
          deleted_at: string | null
          id: string
          metadata: Json
          page_id: string
          reactions: Json
          thread_kind: string
          thread_id: string
          updated_at: string
        }
        Insert: {
          account_id: string
          author_id: string
          body: Json
          created_at?: string
          deleted_at?: string | null
          id?: string
          metadata?: Json
          page_id?: string
          reactions?: Json
          thread_kind?: string
          thread_id: string
          updated_at?: string
        }
        Update: {
          account_id?: string
          author_id?: string
          body?: Json
          created_at?: string
          deleted_at?: string | null
          id?: string
          metadata?: Json
          page_id?: string
          reactions?: Json
          thread_kind?: string
          thread_id?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_comments_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_comments_author_id_fkey"
            columns: ["author_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_comments_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_comments_thread_id_fkey"
            columns: ["thread_id"]
            isOneToOne: false
            referencedRelation: "kb_threads"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_page_attachments: {
        Row: {
          attached_at: string
          attached_by: string | null
          caption: string | null
          file_id: string
          page_id: string
        }
        Insert: {
          attached_at?: string
          attached_by?: string | null
          caption?: string | null
          file_id: string
          page_id: string
        }
        Update: {
          attached_at?: string
          attached_by?: string | null
          caption?: string | null
          file_id?: string
          page_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_attachments_attached_by_fkey"
            columns: ["attached_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_attachments_file_id_fkey"
            columns: ["file_id"]
            isOneToOne: false
            referencedRelation: "account_files"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_attachments_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_page_links: {
        Row: {
          account_id: string
          from_page_id: string
          to_page_id: string
        }
        Insert: {
          account_id: string
          from_page_id: string
          to_page_id: string
        }
        Update: {
          account_id?: string
          from_page_id?: string
          to_page_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_links_from_page_id_fkey"
            columns: ["from_page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_links_from_tenant_fkey"
            columns: ["account_id", "from_page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "kb_page_links_to_page_id_fkey"
            columns: ["to_page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_links_to_tenant_fkey"
            columns: ["account_id", "to_page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      kb_page_versions: {
        Row: {
          account_id: string
          change_note: string | null
          change_kinds: string[]
          content: Json
          created_at: string
          created_by: string | null
          id: string
          icon: string | null
          icon_color: string | null
          page_id: string
          plain_text: string
          properties: Json | null
          text_length: number
          title: string
          updated_at: string
          version_number: number
        }
        Insert: {
          account_id: string
          change_note?: string | null
          change_kinds?: string[]
          content: Json
          created_at?: string
          created_by?: string | null
          id?: string
          icon?: string | null
          icon_color?: string | null
          page_id: string
          plain_text?: string
          properties?: Json | null
          text_length?: number
          title: string
          updated_at?: string
          version_number: number
        }
        Update: {
          account_id?: string
          change_note?: string | null
          change_kinds?: string[]
          content?: Json
          created_at?: string
          created_by?: string | null
          id?: string
          icon?: string | null
          icon_color?: string | null
          page_id?: string
          plain_text?: string
          properties?: Json | null
          text_length?: number
          title?: string
          updated_at?: string
          version_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_versions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_versions_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_versions_page_tenant_fkey"
            columns: ["account_id", "page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      kb_collection_views: {
        Row: {
          account_id: string
          column_widths_json: Json
          collection_id: string
          created_at: string
          created_by: string | null
          description: string
          field_order_ids: Json | null
          filters_json: Json
          grouping_json: Json
          icon: string | null
          layout_settings_json: Json
          sorts_json: Json
          id: string
          name: string
          position: number
          source_block_id: string | null
          tab_display: string
          updated_at: string | null
          updated_by: string | null
          view_type: string
          visible_field_ids: Json | null
        }
        Insert: {
          account_id: string
          column_widths_json?: Json
          collection_id: string
          created_at?: string
          created_by?: string | null
          description?: string
          field_order_ids?: Json | null
          filters_json?: Json
          grouping_json?: Json
          icon?: string | null
          layout_settings_json?: Json
          sorts_json?: Json
          id?: string
          name?: string
          position?: number
          source_block_id?: string | null
          tab_display?: string
          updated_at?: string | null
          updated_by?: string | null
          view_type?: string
          visible_field_ids?: Json | null
        }
        Update: {
          account_id?: string
          column_widths_json?: Json
          collection_id?: string
          created_at?: string
          created_by?: string | null
          description?: string
          field_order_ids?: Json | null
          filters_json?: Json
          grouping_json?: Json
          icon?: string | null
          layout_settings_json?: Json
          sorts_json?: Json
          id?: string
          name?: string
          position?: number
          source_block_id?: string | null
          tab_display?: string
          updated_at?: string | null
          updated_by?: string | null
          view_type?: string
          visible_field_ids?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "kb_collection_views_collection_tenant_fkey"
            columns: ["account_id", "collection_id"]
            isOneToOne: false
            referencedRelation: "kb_collections"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      kb_collections: {
        Row: {
          account_id: string
          collection_key: string
          created_at: string
          created_by: string | null
          id: string
          page_id: string
          schema_json: Json
          title: string
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          account_id: string
          collection_key: string
          created_at?: string
          created_by?: string | null
          id?: string
          page_id: string
          schema_json?: Json
          title?: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          collection_key?: string
          created_at?: string
          created_by?: string | null
          id?: string
          page_id?: string
          schema_json?: Json
          title?: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kb_collections_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_collections_page_tenant_fkey"
            columns: ["account_id", "page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      kb_pages: {
        Row: {
          account_id: string
          content: Json
          cover_url: string | null
          created_at: string
          created_by: string | null
          deleted_at: string | null
          deleted_by: string | null
          deleted_root_id: string | null
          icon: string | null
          icon_color: string | null
          id: string
          locked_at: string | null
          locked_by: string | null
          parent_id: string | null
          plain_text: string
          position: number
          properties: Json
          required_reading: boolean
          search_tsv: unknown
          show_children: boolean | null
          slug: string
          title: string
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          account_id: string
          content?: Json
          cover_url?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          deleted_root_id?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          locked_at?: string | null
          locked_by?: string | null
          parent_id?: string | null
          plain_text?: string
          position?: number
          properties?: Json
          required_reading?: boolean
          search_tsv?: unknown
          show_children?: boolean | null
          slug: string
          title?: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          content?: Json
          cover_url?: string | null
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          deleted_by?: string | null
          deleted_root_id?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          locked_at?: string | null
          locked_by?: string | null
          parent_id?: string | null
          plain_text?: string
          position?: number
          properties?: Json
          required_reading?: boolean
          search_tsv?: unknown
          show_children?: boolean | null
          slug?: string
          title?: string
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kb_pages_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_pages_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_pages_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_pages_parent_tenant_fkey"
            columns: ["account_id", "parent_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "kb_pages_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_templates: {
        Row: {
          account_id: string
          category: string | null
          content: Json
          created_at: string
          created_by: string | null
          description: string | null
          icon: string | null
          icon_color: string | null
          id: string
          is_system_default: boolean
          name: string
          properties: Json
          updated_at: string | null
          updated_by: string | null
        }
        Insert: {
          account_id: string
          category?: string | null
          content?: Json
          created_at?: string
          created_by?: string | null
          description?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          is_system_default?: boolean
          name: string
          properties?: Json
          updated_at?: string | null
          updated_by?: string | null
        }
        Update: {
          account_id?: string
          category?: string | null
          content?: Json
          created_at?: string
          created_by?: string | null
          description?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          is_system_default?: boolean
          name?: string
          properties?: Json
          updated_at?: string | null
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "kb_templates_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_templates_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_templates_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_page_embeddings: {
        Row: {
          account_id: string
          chunk_index: number
          content_chunk: string
          created_at: string
          embedding: string
          id: number
          page_id: string
        }
        Insert: {
          account_id: string
          chunk_index: number
          content_chunk: string
          created_at?: string
          embedding: string
          id?: number
          page_id: string
        }
        Update: {
          account_id?: string
          chunk_index?: number
          content_chunk?: string
          created_at?: string
          embedding?: string
          id?: number
          page_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_embeddings_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_embeddings_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_page_reading_state: {
        Row: {
          account_id: string
          page_id: string
          reminded_at: string | null
          reread_dismissed_at: string | null
          reread_dismissed_version: number | null
          reread_from_version: number | null
          updated_at: string
        }
        Insert: {
          account_id: string
          page_id: string
          reminded_at?: string | null
          reread_dismissed_at?: string | null
          reread_dismissed_version?: number | null
          reread_from_version?: number | null
          updated_at?: string
        }
        Update: {
          account_id?: string
          page_id?: string
          reminded_at?: string | null
          reread_dismissed_at?: string | null
          reread_dismissed_version?: number | null
          reread_from_version?: number | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_reading_state_page_fkey"
            columns: ["account_id", "page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      kb_page_reads: {
        Row: {
          account_id: string
          page_id: string
          read_at: string
          read_version: number
          user_id: string
        }
        Insert: {
          account_id: string
          page_id: string
          read_at?: string
          read_version?: number
          user_id: string
        }
        Update: {
          account_id?: string
          page_id?: string
          read_at?: string
          read_version?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_reads_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_reads_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_page_user_mentions: {
        Row: {
          account_id: string
          first_notified_at: string
          page_id: string
          user_id: string
        }
        Insert: {
          account_id: string
          first_notified_at?: string
          page_id: string
          user_id: string
        }
        Update: {
          account_id?: string
          first_notified_at?: string
          page_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_user_mentions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_user_mentions_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_page_view_sessions: {
        Row: {
          account_id: string
          created_at: string
          duration_seconds: number
          ended_at: string
          id: string
          page_id: string
          started_at: string
          user_id: string
        }
        Insert: {
          account_id: string
          created_at?: string
          duration_seconds: number
          ended_at: string
          id?: string
          page_id: string
          started_at: string
          user_id: string
        }
        Update: {
          account_id?: string
          created_at?: string
          duration_seconds?: number
          ended_at?: string
          id?: string
          page_id?: string
          started_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_page_view_sessions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_page_view_sessions_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_threads: {
        Row: {
          account_id: string
          created_at: string
          created_by: string | null
          deleted_at: string | null
          id: string
          kind: string
          metadata: Json
          page_id: string
          resolved: boolean
          resolved_at: string | null
          resolved_by: string | null
          updated_at: string
        }
        Insert: {
          account_id: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          kind?: string
          metadata?: Json
          page_id: string
          resolved?: boolean
          resolved_at?: string | null
          resolved_by?: string | null
          updated_at?: string
        }
        Update: {
          account_id?: string
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          id?: string
          kind?: string
          metadata?: Json
          page_id?: string
          resolved?: boolean
          resolved_at?: string | null
          resolved_by?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_threads_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_threads_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_threads_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_threads_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      kb_user_favorites: {
        Row: {
          account_id: string
          created_at: string
          page_id: string
          user_id: string
        }
        Insert: {
          account_id: string
          created_at?: string
          page_id: string
          user_id: string
        }
        Update: {
          account_id?: string
          created_at?: string
          page_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "kb_user_favorites_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "kb_user_favorites_page_id_fkey"
            columns: ["page_id"]
            isOneToOne: false
            referencedRelation: "kb_pages"
            referencedColumns: ["id"]
          },
        ]
      }
      legal_entities: {
        Row: {
          account_id: string
          accountant_name: string | null
          actual_address: string | null
          created_at: string
          created_by: string | null
          dadata_synced_at: string | null
          default_account_number: string | null
          default_bank_name: string | null
          default_bik: string | null
          default_corr_account: string | null
          director_name: string | null
          director_position: string | null
          email: string | null
          id: string
          inn: string | null
          is_active: boolean
          kpp: string | null
          legal_address: string | null
          legal_form: Database["public"]["Enums"]["legal_form_enum"]
          name: string
          ogrn: string | null
          okpo: string | null
          okved: string | null
          phone: string | null
          postal_address: string | null
          short_name: string | null
          signature_basis: string | null
          tax_system: Database["public"]["Enums"]["tax_system_enum"] | null
          updated_at: string | null
          updated_by: string | null
          vat_payer: boolean
          website: string | null
        }
        Insert: {
          account_id: string
          accountant_name?: string | null
          actual_address?: string | null
          created_at?: string
          created_by?: string | null
          dadata_synced_at?: string | null
          default_account_number?: string | null
          default_bank_name?: string | null
          default_bik?: string | null
          default_corr_account?: string | null
          director_name?: string | null
          director_position?: string | null
          email?: string | null
          id?: string
          inn?: string | null
          is_active?: boolean
          kpp?: string | null
          legal_address?: string | null
          legal_form: Database["public"]["Enums"]["legal_form_enum"]
          name: string
          ogrn?: string | null
          okpo?: string | null
          okved?: string | null
          phone?: string | null
          postal_address?: string | null
          short_name?: string | null
          signature_basis?: string | null
          tax_system?: Database["public"]["Enums"]["tax_system_enum"] | null
          updated_at?: string | null
          updated_by?: string | null
          vat_payer?: boolean
          website?: string | null
        }
        Update: {
          account_id?: string
          accountant_name?: string | null
          actual_address?: string | null
          created_at?: string
          created_by?: string | null
          dadata_synced_at?: string | null
          default_account_number?: string | null
          default_bank_name?: string | null
          default_bik?: string | null
          default_corr_account?: string | null
          director_name?: string | null
          director_position?: string | null
          email?: string | null
          id?: string
          inn?: string | null
          is_active?: boolean
          kpp?: string | null
          legal_address?: string | null
          legal_form?: Database["public"]["Enums"]["legal_form_enum"]
          name?: string
          ogrn?: string | null
          okpo?: string | null
          okved?: string | null
          phone?: string | null
          postal_address?: string | null
          short_name?: string | null
          signature_basis?: string | null
          tax_system?: Database["public"]["Enums"]["tax_system_enum"] | null
          updated_at?: string | null
          updated_by?: string | null
          vat_payer?: boolean
          website?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "legal_entities_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "legal_entities_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "legal_entities_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      legal_entity_attachments: {
        Row: {
          description: string | null
          document_type: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id: string
          legal_entity_id: string
        }
        Insert: {
          description?: string | null
          document_type?: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id: string
          legal_entity_id: string
        }
        Update: {
          description?: string | null
          document_type?: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id?: string
          legal_entity_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "legal_entity_attachments_file_id_fkey"
            columns: ["file_id"]
            isOneToOne: false
            referencedRelation: "account_files"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "legal_entity_attachments_legal_entity_id_fkey"
            columns: ["legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["id"]
          },
        ]
      }
      notifications: {
        Row: {
          actor_user_id: string | null
          archived_at: string | null
          body: string | null
          category: string
          created_at: string
          entity_id: string | null
          entity_type: string | null
          id: string
          link: string | null
          payload: Json
          pushed_at: string | null
          read: boolean
          title: string
          type: string
          user_id: string
          venue_id: string | null
        }
        Insert: {
          actor_user_id?: string | null
          archived_at?: string | null
          body?: string | null
          category?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          link?: string | null
          payload?: Json
          pushed_at?: string | null
          read?: boolean
          title: string
          type?: string
          user_id: string
          venue_id?: string | null
        }
        Update: {
          actor_user_id?: string | null
          archived_at?: string | null
          body?: string | null
          category?: string
          created_at?: string
          entity_id?: string | null
          entity_type?: string | null
          id?: string
          link?: string | null
          payload?: Json
          pushed_at?: string | null
          read?: boolean
          title?: string
          type?: string
          user_id?: string
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "notifications_venue_id_fkey"
            columns: ["venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_adjustment_notifications: {
        Row: {
          account_id: string
          adjustment_id: string
          attempts: number
          available_at: string
          claimed_at: string | null
          created_at: string
          last_error: string | null
          message_id: number | null
          state: string
          updated_at: string
          venue_id: string
        }
        Insert: {
          account_id: string
          adjustment_id: string
          attempts?: number
          available_at?: string
          claimed_at?: string | null
          created_at?: string
          last_error?: string | null
          message_id?: number | null
          state?: string
          updated_at?: string
          venue_id: string
        }
        Update: {
          account_id?: string
          adjustment_id?: string
          attempts?: number
          available_at?: string
          claimed_at?: string | null
          created_at?: string
          last_error?: string | null
          message_id?: number | null
          state?: string
          updated_at?: string
          venue_id?: string
        }
        Relationships: []
      }
      payroll_official_employments: {
        Row: {
          account_id: string
          agency: boolean
          archived_at: string | null
          archived_by: string | null
          contract_date: string | null
          contract_number: string | null
          contract_path: string | null
          created_at: string
          created_by: string | null
          employee_id: string
          ends_on: string | null
          id: string
          position: string
          starts_on: string
          updated_at: string
          updated_by: string | null
          venue_id: string
        }
        Insert: {
          account_id: string
          agency?: boolean
          archived_at?: string | null
          archived_by?: string | null
          contract_date?: string | null
          contract_number?: string | null
          contract_path?: string | null
          created_at?: string
          created_by?: string | null
          employee_id: string
          ends_on?: string | null
          id?: string
          position: string
          starts_on: string
          updated_at?: string
          updated_by?: string | null
          venue_id: string
        }
        Update: {
          account_id?: string
          agency?: boolean
          archived_at?: string | null
          archived_by?: string | null
          contract_date?: string | null
          contract_number?: string | null
          contract_path?: string | null
          created_at?: string
          created_by?: string | null
          employee_id?: string
          ends_on?: string | null
          id?: string
          position?: string
          starts_on?: string
          updated_at?: string
          updated_by?: string | null
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_official_employments_archived_by_fkey"
            columns: ["archived_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_official_employments_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_official_employments_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_official_months: {
        Row: {
          account_id: string
          created_at: string
          employee_id: string
          employment_id: string
          gross: number | null
          id: string
          kind: string
          month: string
          payment_id: string | null
          reason: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: string
          venue_id: string
        }
        Insert: {
          account_id: string
          created_at?: string
          employee_id: string
          employment_id: string
          gross?: number | null
          id?: string
          kind: string
          month: string
          payment_id?: string | null
          reason?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status: string
          venue_id: string
        }
        Update: {
          account_id?: string
          created_at?: string
          employee_id?: string
          employment_id?: string
          gross?: number | null
          id?: string
          kind?: string
          month?: string
          payment_id?: string | null
          reason?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_official_months_employment_fkey"
            columns: ["account_id", "venue_id", "employment_id"]
            isOneToOne: false
            referencedRelation: "payroll_official_employments"
            referencedColumns: ["account_id", "venue_id", "id"]
          },
          {
            foreignKeyName: "payroll_official_months_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      payroll_official_salaries: {
        Row: {
          account_id: string
          created_at: string
          created_by: string | null
          document_path: string | null
          employment_id: string
          gross: number
          id: string
          valid_from: string
          venue_id: string
        }
        Insert: {
          account_id: string
          created_at?: string
          created_by?: string | null
          document_path?: string | null
          employment_id: string
          gross: number
          id?: string
          valid_from: string
          venue_id: string
        }
        Update: {
          account_id?: string
          created_at?: string
          created_by?: string | null
          document_path?: string | null
          employment_id?: string
          gross?: number
          id?: string
          valid_from?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "payroll_official_salaries_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "payroll_official_salaries_employment_fkey"
            columns: ["account_id", "venue_id", "employment_id"]
            isOneToOne: false
            referencedRelation: "payroll_official_employments"
            referencedColumns: ["account_id", "venue_id", "id"]
          },
        ]
      }
      payroll_payout_issues: {
        Row: {
          account_id: string
          bank_account_id: string
          business_date: string
          cash: Json | null
          created_at: string
          created_by: string | null
          id: string
          input_snapshot: Json
          lines: Json
          message: string | null
          message_error: string | null
          message_sent_at: string | null
          method: string
          plan_id: string
          request_key: string
          total: number
          venue_id: string
        }
        Insert: {
          account_id: string
          bank_account_id: string
          business_date: string
          cash?: Json | null
          created_at?: string
          created_by?: string | null
          id?: string
          input_snapshot: Json
          lines: Json
          message?: string | null
          message_error?: string | null
          message_sent_at?: string | null
          method: string
          plan_id: string
          request_key: string
          total: number
          venue_id: string
        }
        Update: {
          account_id?: string
          bank_account_id?: string
          business_date?: string
          cash?: Json | null
          created_at?: string
          created_by?: string | null
          id?: string
          input_snapshot?: Json
          lines?: Json
          message?: string | null
          message_error?: string | null
          message_sent_at?: string | null
          method?: string
          plan_id?: string
          request_key?: string
          total?: number
          venue_id?: string
        }
        Relationships: []
      }
      payroll_payout_plans: {
        Row: {
          account_id: string
          approved_at: string | null
          approved_by: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          created_at: string
          created_by: string | null
          id: string
          month: string
          payout_no: number
          schedule: string
          state: string
          venue_id: string
          version: number
          window_from: string
          window_to: string
        }
        Insert: {
          account_id: string
          approved_at?: string | null
          approved_by?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          month: string
          payout_no: number
          schedule: string
          state?: string
          venue_id: string
          version?: number
          window_from: string
          window_to: string
        }
        Update: {
          account_id?: string
          approved_at?: string | null
          approved_by?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          created_at?: string
          created_by?: string | null
          id?: string
          month?: string
          payout_no?: number
          schedule?: string
          state?: string
          venue_id?: string
          version?: number
          window_from?: string
          window_to?: string
        }
        Relationships: []
      }
      payroll_payout_rows: {
        Row: {
          account_id: string
          amount: number
          breakdown: Json
          employee_id: string
          handed_out_at: string | null
          handed_out_by: string | null
          id: string
          issued: number
          pay_date: string | null
          plan_id: string
          state: string
          updated_at: string
          updated_by: string | null
          venue_id: string
        }
        Insert: {
          account_id: string
          amount: number
          breakdown?: Json
          employee_id: string
          handed_out_at?: string | null
          handed_out_by?: string | null
          id?: string
          issued?: number
          pay_date?: string | null
          plan_id: string
          state?: string
          updated_at?: string
          updated_by?: string | null
          venue_id: string
        }
        Update: {
          account_id?: string
          amount?: number
          breakdown?: Json
          employee_id?: string
          handed_out_at?: string | null
          handed_out_by?: string | null
          id?: string
          issued?: number
          pay_date?: string | null
          plan_id?: string
          state?: string
          updated_at?: string
          updated_by?: string | null
          venue_id?: string
        }
        Relationships: []
      }
      payroll_payout_settings: {
        Row: {
          account_id: string
          bank_account_id: string | null
          chat_id: string | null
          min_cash: number
          schedules: Json
          updated_at: string
          updated_by: string | null
          venue_id: string
        }
        Insert: {
          account_id: string
          bank_account_id?: string | null
          chat_id?: string | null
          min_cash?: number
          schedules?: Json
          updated_at?: string
          updated_by?: string | null
          venue_id: string
        }
        Update: {
          account_id?: string
          bank_account_id?: string | null
          chat_id?: string | null
          min_cash?: number
          schedules?: Json
          updated_at?: string
          updated_by?: string | null
          venue_id?: string
        }
        Relationships: []
      }
      payroll_station_marks: {
        Row: {
          account_id: string
          business_date: string
          created_by: string | null
          employee_id: string
          fact_id: number
          id: string
          marked_at: string
          shift_id: string | null
          station_id: string
          venue_id: string
        }
        Insert: {
          account_id: string
          business_date: string
          created_by?: string | null
          employee_id: string
          fact_id?: never
          id?: string
          marked_at?: string
          shift_id?: string | null
          station_id: string
          venue_id: string
        }
        Update: {
          account_id?: string
          business_date?: string
          created_by?: string | null
          employee_id?: string
          fact_id?: never
          id?: string
          marked_at?: string
          shift_id?: string | null
          station_id?: string
          venue_id?: string
        }
        Relationships: []
      }
      permissions: {
        Row: {
          code: string
          description: string
          id: string
          module: string
          station_only: boolean
        }
        Insert: {
          code: string
          description: string
          id?: string
          module: string
          station_only?: boolean
        }
        Update: {
          code?: string
          description?: string
          id?: string
          module?: string
          station_only?: boolean
        }
        Relationships: []
      }
      profiles: {
        Row: {
          active_venue_id: string | null
          address: string | null
          avatar_url: string | null
          birth_date: string | null
          birth_date_set_at: string | null
          created_at: string
          first_name: string | null
          gender: string | null
          id: string
          last_name: string | null
          phone: string | null
          photo_url: string | null
          telegram_id: string | null
        }
        Insert: {
          active_venue_id?: string | null
          address?: string | null
          avatar_url?: string | null
          birth_date?: string | null
          birth_date_set_at?: string | null
          created_at?: string
          first_name?: string | null
          gender?: string | null
          id: string
          last_name?: string | null
          phone?: string | null
          photo_url?: string | null
          telegram_id?: string | null
        }
        Update: {
          active_venue_id?: string | null
          address?: string | null
          avatar_url?: string | null
          birth_date?: string | null
          birth_date_set_at?: string | null
          created_at?: string
          first_name?: string | null
          gender?: string | null
          id?: string
          last_name?: string | null
          phone?: string | null
          photo_url?: string | null
          telegram_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "profiles_active_venue_id_fkey"
            columns: ["active_venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          id: string
          last_seen_at: string
          p256dh: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          id?: string
          last_seen_at?: string
          p256dh: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          id?: string
          last_seen_at?: string
          p256dh?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: []
      }
      reservation_tables: {
        Row: {
          account_id: string
          active: boolean
          holds: boolean
          id: string
          period: unknown
          released_at: string | null
          reservation_id: string
          since: string | null
          table_id: string
        }
        Insert: {
          account_id: string
          active?: boolean
          holds?: boolean
          id?: string
          period: unknown
          released_at?: string | null
          reservation_id: string
          since?: string | null
          table_id: string
        }
        Update: {
          account_id?: string
          active?: boolean
          holds?: boolean
          id?: string
          period?: unknown
          released_at?: string | null
          reservation_id?: string
          since?: string | null
          table_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "reservation_tables_account_id_reservation_id_fkey"
            columns: ["account_id", "reservation_id"]
            isOneToOne: false
            referencedRelation: "reservations"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "reservation_tables_account_id_table_id_fkey"
            columns: ["account_id", "table_id"]
            isOneToOne: false
            referencedRelation: "venue_tables"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      reservations: {
        Row: {
          account_id: string
          arrived_at: string | null
          business_date: string
          cars: string[]
          channel: string
          confirmed: boolean
          created_at: string
          created_by: string | null
          deposit: Json | null
          duration_min: number
          finished_at: string | null
          guest_id: string | null
          hookah: Json | null
          id: string
          late_min: number | null
          party_size: number
          pass_ordered_at: string | null
          pass_ordered_by: string | null
          revision: number
          rules_ack: boolean
          starts_at: string
          state: string
          updated_at: string
          venue_id: string
          voided: boolean
          wants: Json
          wishes: string | null
        }
        Insert: {
          account_id: string
          arrived_at?: string | null
          business_date: string
          cars?: string[]
          channel: string
          confirmed?: boolean
          created_at?: string
          created_by?: string | null
          deposit?: Json | null
          duration_min: number
          finished_at?: string | null
          guest_id?: string | null
          hookah?: Json | null
          id?: string
          late_min?: number | null
          party_size: number
          pass_ordered_at?: string | null
          pass_ordered_by?: string | null
          revision?: number
          rules_ack?: boolean
          starts_at: string
          state?: string
          updated_at?: string
          venue_id: string
          voided?: boolean
          wants?: Json
          wishes?: string | null
        }
        Update: {
          account_id?: string
          arrived_at?: string | null
          business_date?: string
          cars?: string[]
          channel?: string
          confirmed?: boolean
          created_at?: string
          created_by?: string | null
          deposit?: Json | null
          duration_min?: number
          finished_at?: string | null
          guest_id?: string | null
          hookah?: Json | null
          id?: string
          late_min?: number | null
          party_size?: number
          pass_ordered_at?: string | null
          pass_ordered_by?: string | null
          revision?: number
          rules_ack?: boolean
          starts_at?: string
          state?: string
          updated_at?: string
          venue_id?: string
          voided?: boolean
          wants?: Json
          wishes?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reservations_account_id_venue_id_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "reservations_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reservations_pass_ordered_by_fkey"
            columns: ["pass_ordered_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      role_permissions: {
        Row: {
          granted: boolean
          permission_id: string
          role_id: string
        }
        Insert: {
          granted?: boolean
          permission_id: string
          role_id: string
        }
        Update: {
          granted?: boolean
          permission_id?: string
          role_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "role_permissions_permission_id_fkey"
            columns: ["permission_id"]
            isOneToOne: false
            referencedRelation: "permissions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "role_permissions_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
        ]
      }
      departments: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          head_role_id: string | null
          icon: string | null
          icon_color: string | null
          id: string
          name: string
          updated_at: string
          updated_by: string | null
          venue_id: string
        }
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          head_role_id?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          name: string
          updated_at?: string
          updated_by?: string | null
          venue_id: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          head_role_id?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          name?: string
          updated_at?: string
          updated_by?: string | null
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "departments_head_role_id_fkey"
            columns: ["head_role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "departments_venue_id_fkey"
            columns: ["venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      roles: {
        Row: {
          archived_at: string | null
          archived_by: string | null
          code: string
          comment: string | null
          created_at: string
          created_by: string | null
          department_id: string | null
          icon: string | null
          icon_color: string | null
          id: string
          name: string
          permission_template: string | null
          requires_medical_book: boolean
          updated_at: string
          updated_by: string | null
          venue_id: string | null
        }
        Insert: {
          archived_at?: string | null
          archived_by?: string | null
          code: string
          comment?: string | null
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          name: string
          permission_template?: string | null
          requires_medical_book?: boolean
          updated_at?: string
          updated_by?: string | null
          venue_id?: string | null
        }
        Update: {
          archived_at?: string | null
          archived_by?: string | null
          code?: string
          comment?: string | null
          created_at?: string
          created_by?: string | null
          department_id?: string | null
          icon?: string | null
          icon_color?: string | null
          id?: string
          name?: string
          permission_template?: string | null
          requires_medical_book?: boolean
          updated_at?: string
          updated_by?: string | null
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "roles_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roles_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: false
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "roles_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_month_plans: {
        Row: {
          account_id: string
          alcohol: number | null
          alcohol_suggested: number | null
          created_at: string
          created_by: string | null
          id: string
          month: string
          price_increase_percent: number | null
          turnover: number | null
          updated_at: string
          updated_by: string | null
          venue_id: string
        }
        Insert: {
          account_id: string
          alcohol?: number | null
          alcohol_suggested?: number | null
          created_at?: string
          created_by?: string | null
          id?: string
          month: string
          price_increase_percent?: number | null
          turnover?: number | null
          updated_at?: string
          updated_by?: string | null
          venue_id: string
        }
        Update: {
          account_id?: string
          alcohol?: number | null
          alcohol_suggested?: number | null
          created_at?: string
          created_by?: string | null
          id?: string
          month?: string
          price_increase_percent?: number | null
          turnover?: number | null
          updated_at?: string
          updated_by?: string | null
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_month_plans_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "sales_month_plans_account_id_venue_id_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      sales_upsell_days: {
        Row: {
          account_id: string
          attempts: number
          business_date: string
          catalog_at: string | null
          claimed_at: string | null
          computed_at: string | null
          department_id: string
          id: string
          job_id: string | null
          last_error: string | null
          lease_token: string | null
          provisional: boolean
          next_retry_at: string
          result: Json | null
          rule_id: string
          state: string
          venue_id: string
        }
        Insert: {
          account_id: string
          attempts?: number
          business_date: string
          catalog_at?: string | null
          claimed_at?: string | null
          computed_at?: string | null
          department_id: string
          id?: string
          job_id?: string | null
          last_error?: string | null
          lease_token?: string | null
          provisional?: boolean
          next_retry_at?: string
          result?: Json | null
          rule_id: string
          state?: string
          venue_id: string
        }
        Update: {
          account_id?: string
          attempts?: number
          business_date?: string
          catalog_at?: string | null
          claimed_at?: string | null
          computed_at?: string | null
          department_id?: string
          id?: string
          job_id?: string | null
          last_error?: string | null
          lease_token?: string | null
          provisional?: boolean
          next_retry_at?: string
          result?: Json | null
          rule_id?: string
          state?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_upsell_days_account_id_venue_id_department_id_fkey"
            columns: ["account_id", "venue_id", "department_id"]
            isOneToOne: false
            referencedRelation: "sales_upsell_departments"
            referencedColumns: ["account_id", "venue_id", "department_id"]
          },
          {
            foreignKeyName: "sales_upsell_days_department_id_rule_id_fkey"
            columns: ["department_id", "rule_id"]
            isOneToOne: false
            referencedRelation: "sales_upsell_rules"
            referencedColumns: ["department_id", "id"]
          },
        ]
      }
      sales_upsell_departments: {
        Row: {
          account_id: string
          created_at: string
          department_id: string
          legacy_kind: string | null
          venue_id: string
          version: number
        }
        Insert: {
          account_id: string
          created_at?: string
          department_id: string
          legacy_kind?: string | null
          venue_id: string
          version?: number
        }
        Update: {
          account_id?: string
          created_at?: string
          department_id?: string
          legacy_kind?: string | null
          venue_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "sales_upsell_departments_account_id_venue_id_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "sales_upsell_departments_department_id_fkey"
            columns: ["department_id"]
            isOneToOne: true
            referencedRelation: "departments"
            referencedColumns: ["id"]
          },
        ]
      }
      sales_upsell_rules: {
        Row: {
          account_id: string
          created_at: string
          created_by: string | null
          department_id: string
          id: string
          lines: Json
          reason: string
          valid_from: string
          venue_id: string
        }
        Insert: {
          account_id: string
          created_at?: string
          created_by?: string | null
          department_id: string
          id?: string
          lines: Json
          reason: string
          valid_from: string
          venue_id: string
        }
        Update: {
          account_id?: string
          created_at?: string
          created_by?: string | null
          department_id?: string
          id?: string
          lines?: Json
          reason?: string
          valid_from?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sales_upsell_rules_account_id_venue_id_department_id_fkey"
            columns: ["account_id", "venue_id", "department_id"]
            isOneToOne: false
            referencedRelation: "sales_upsell_departments"
            referencedColumns: ["account_id", "venue_id", "department_id"]
          },
          {
            foreignKeyName: "sales_upsell_rules_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_count_commits: {
        Row: {
          account_id: string
          attempts: number
          created_at: string
          document_id: string | null
          id: string
          last_error: string | null
          lease_token: string | null
          next_attempt_at: string
          occurrence_id: string
          qr_document_id: number | null
          status: string
          telegram_attempts: number
          telegram_next_attempt_at: string | null
          telegram_status: string
          updated_at: string
          venue_id: string
        }
        Insert: {
          account_id: string
          attempts?: number
          created_at?: string
          document_id?: string | null
          id?: string
          last_error?: string | null
          lease_token?: string | null
          next_attempt_at?: string
          occurrence_id: string
          qr_document_id?: number | null
          status?: string
          telegram_attempts?: number
          telegram_next_attempt_at?: string | null
          telegram_status?: string
          updated_at?: string
          venue_id: string
        }
        Update: {
          account_id?: string
          attempts?: number
          created_at?: string
          document_id?: string | null
          id?: string
          last_error?: string | null
          lease_token?: string | null
          next_attempt_at?: string
          occurrence_id?: string
          qr_document_id?: number | null
          status?: string
          telegram_attempts?: number
          telegram_next_attempt_at?: string | null
          telegram_status?: string
          updated_at?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_count_commits_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_count_commits_account_id_document_id_fkey"
            columns: ["account_id", "document_id"]
            isOneToOne: false
            referencedRelation: "documents"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "stock_count_commits_occurrence_id_fkey"
            columns: ["occurrence_id"]
            isOneToOne: true
            referencedRelation: "schedule_task_occurrences"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_count_commits_venue_id_fkey"
            columns: ["venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_attachments: {
        Row: {
          document_type: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id: string
          transaction_id: string
        }
        Insert: {
          document_type?: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id: string
          transaction_id: string
        }
        Update: {
          document_type?: Database["public"]["Enums"]["attachment_document_type_enum"]
          file_id?: string
          transaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_attachments_file_id_fkey"
            columns: ["file_id"]
            isOneToOne: false
            referencedRelation: "account_files"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_attachments_transaction_id_fkey"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      transactions: {
        Row: {
          account_id: string
          amount: number
          bank_account_id: string
          category_id: string | null
          counterparty_id: string | null
          created_at: string
          created_by: string | null
          currency: string
          date: string
          deleted_at: string | null
          deleted_by: string | null
          description: string | null
          id: string
          legal_entity_id: string
          public_id: number
          source: Database["public"]["Enums"]["transaction_source_enum"]
          source_external_id: string | null
          to_bank_account_id: string | null
          to_legal_entity_id: string | null
          type: Database["public"]["Enums"]["transaction_type_enum"]
          updated_at: string | null
          updated_by: string | null
          venue_id: string | null
        }
        Insert: {
          account_id: string
          amount: number
          bank_account_id: string
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          date: string
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          id?: string
          legal_entity_id: string
          public_id?: number
          source?: Database["public"]["Enums"]["transaction_source_enum"]
          source_external_id?: string | null
          to_bank_account_id?: string | null
          to_legal_entity_id?: string | null
          type: Database["public"]["Enums"]["transaction_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
          venue_id?: string | null
        }
        Update: {
          account_id?: string
          amount?: number
          bank_account_id?: string
          category_id?: string | null
          counterparty_id?: string | null
          created_at?: string
          created_by?: string | null
          currency?: string
          date?: string
          deleted_at?: string | null
          deleted_by?: string | null
          description?: string | null
          id?: string
          legal_entity_id?: string
          public_id?: number
          source?: Database["public"]["Enums"]["transaction_source_enum"]
          source_external_id?: string | null
          to_bank_account_id?: string | null
          to_legal_entity_id?: string | null
          type?: Database["public"]["Enums"]["transaction_type_enum"]
          updated_at?: string | null
          updated_by?: string | null
          venue_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "transactions_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_bank_account_tenant_fkey"
            columns: ["account_id", "bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "transactions_category_tenant_fkey"
            columns: ["account_id", "category_id"]
            isOneToOne: false
            referencedRelation: "finance_categories"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "transactions_counterparty_tenant_fkey"
            columns: ["account_id", "counterparty_id"]
            isOneToOne: false
            referencedRelation: "counterparties"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "transactions_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_deleted_by_fkey"
            columns: ["deleted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_legal_entity_tenant_fkey"
            columns: ["account_id", "legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "transactions_to_bank_account_tenant_fkey"
            columns: ["account_id", "to_bank_account_id"]
            isOneToOne: false
            referencedRelation: "bank_accounts"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "transactions_to_legal_entity_tenant_fkey"
            columns: ["account_id", "to_legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "transactions_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_venue_tenant_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      staff_account_details: {
        Row: {
          account_id: string
          comment: string | null
          created_at: string
          created_by: string | null
          employment_date: string | null
          medical_book_date: string | null
          medical_book_number: string | null
          passport_photos: string[]
          updated_at: string
          updated_by: string | null
          user_id: string
        }
        Insert: {
          account_id: string
          comment?: string | null
          created_at?: string
          created_by?: string | null
          employment_date?: string | null
          medical_book_date?: string | null
          medical_book_number?: string | null
          passport_photos?: string[]
          updated_at?: string
          updated_by?: string | null
          user_id: string
        }
        Update: {
          account_id?: string
          comment?: string | null
          created_at?: string
          created_by?: string | null
          employment_date?: string | null
          medical_book_date?: string | null
          medical_book_number?: string | null
          passport_photos?: string[]
          updated_at?: string
          updated_by?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "staff_account_details_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "staff_account_details_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_act_lines: {
        Row: {
          account_id: string
          act_id: string
          amount_cents: number | null
          group_key: string | null
          id: string
          measure_unit_id: number | null
          my_fault: boolean
          position: number
          product_id: string
          product_name: string
          quantity: number
          reason_external_id: number | null
          role: string
          store_external_id: number | null
          unit_name: string | null
          vat_rate: number | null
        }
        Insert: {
          account_id: string
          act_id: string
          amount_cents?: number | null
          group_key?: string | null
          id?: string
          measure_unit_id?: number | null
          my_fault?: boolean
          position: number
          product_id: string
          product_name: string
          quantity: number
          reason_external_id?: number | null
          role?: string
          store_external_id?: number | null
          unit_name?: string | null
          vat_rate?: number | null
        }
        Update: {
          account_id?: string
          act_id?: string
          amount_cents?: number | null
          group_key?: string | null
          id?: string
          measure_unit_id?: number | null
          my_fault?: boolean
          position?: number
          product_id?: string
          product_name?: string
          quantity?: number
          reason_external_id?: number | null
          role?: string
          store_external_id?: number | null
          unit_name?: string | null
          vat_rate?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_act_lines_account_id_act_id_fkey"
            columns: ["account_id", "act_id"]
            isOneToOne: false
            referencedRelation: "stock_acts"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "stock_act_lines_account_id_product_id_fkey"
            columns: ["account_id", "product_id"]
            isOneToOne: false
            referencedRelation: "ingredients"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      stock_act_photos: {
        Row: {
          account_id: string
          act_id: string
          file_id: string
          id: string
          line_id: string | null
          position: number
        }
        Insert: {
          account_id: string
          act_id: string
          file_id: string
          id?: string
          line_id?: string | null
          position?: number
        }
        Update: {
          account_id?: string
          act_id?: string
          file_id?: string
          id?: string
          line_id?: string | null
          position?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_act_photos_account_id_act_id_fkey"
            columns: ["account_id", "act_id"]
            isOneToOne: false
            referencedRelation: "stock_acts"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "stock_act_photos_account_id_line_id_fkey"
            columns: ["account_id", "line_id"]
            isOneToOne: false
            referencedRelation: "stock_act_lines"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "stock_act_photos_file_id_fkey"
            columns: ["file_id"]
            isOneToOne: false
            referencedRelation: "account_files"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_act_qr_docs: {
        Row: {
          account_id: string
          act_id: string
          deleted: boolean
          group_key: string | null
          id: string
          payer_applied_at: string | null
          processed: boolean
          qr_external_id: number | null
          qr_number: string | null
          reason_external_id: number | null
          store_external_id: number
          synced_at: string | null
        }
        Insert: {
          account_id: string
          act_id: string
          deleted?: boolean
          group_key?: string | null
          id?: string
          payer_applied_at?: string | null
          processed?: boolean
          qr_external_id?: number | null
          qr_number?: string | null
          reason_external_id?: number | null
          store_external_id: number
          synced_at?: string | null
        }
        Update: {
          account_id?: string
          act_id?: string
          deleted?: boolean
          group_key?: string | null
          id?: string
          payer_applied_at?: string | null
          processed?: boolean
          qr_external_id?: number | null
          qr_number?: string | null
          reason_external_id?: number | null
          store_external_id?: number
          synced_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "stock_act_qr_docs_account_id_act_id_fkey"
            columns: ["account_id", "act_id"]
            isOneToOne: false
            referencedRelation: "stock_acts"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      stock_acts: {
        Row: {
          account_id: string
          auto_post_by: string | null
          business_date: string
          comment: string | null
          created_at: string
          created_by: string | null
          from_phone: boolean
          id: string
          kind: string
          last_error: string | null
          occurred_at: string
          payer_applied_at: string | null
          payer_key: string | null
          payer_pool: string | null
          posted_at: string | null
          posted_by: string | null
          qr_synced_revision: number | null
          reject_reason: string | null
          rejected_at: string | null
          rejected_by: string | null
          request_key: string | null
          revision: number
          send_hold: boolean
          status: string
          supplier_external_id: string | null
          supplier_name: string | null
          supplier_number: string | null
          template_id: string | null
          template_name: string | null
          updated_at: string
          venue_id: string
        }
        Insert: {
          account_id: string
          auto_post_by?: string | null
          business_date: string
          comment?: string | null
          created_at?: string
          created_by?: string | null
          from_phone?: boolean
          id?: string
          kind: string
          last_error?: string | null
          occurred_at?: string
          payer_applied_at?: string | null
          payer_key?: string | null
          payer_pool?: string | null
          posted_at?: string | null
          posted_by?: string | null
          qr_synced_revision?: number | null
          reject_reason?: string | null
          rejected_at?: string | null
          rejected_by?: string | null
          request_key?: string | null
          revision?: number
          send_hold?: boolean
          status?: string
          supplier_external_id?: string | null
          supplier_name?: string | null
          supplier_number?: string | null
          template_id?: string | null
          template_name?: string | null
          updated_at?: string
          venue_id: string
        }
        Update: {
          account_id?: string
          auto_post_by?: string | null
          business_date?: string
          comment?: string | null
          created_at?: string
          created_by?: string | null
          from_phone?: boolean
          id?: string
          kind?: string
          last_error?: string | null
          occurred_at?: string
          payer_applied_at?: string | null
          payer_key?: string | null
          payer_pool?: string | null
          posted_at?: string | null
          posted_by?: string | null
          qr_synced_revision?: number | null
          reject_reason?: string | null
          rejected_at?: string | null
          rejected_by?: string | null
          request_key?: string | null
          revision?: number
          send_hold?: boolean
          status?: string
          supplier_external_id?: string | null
          supplier_name?: string | null
          supplier_number?: string | null
          template_id?: string | null
          template_name?: string | null
          updated_at?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_acts_account_id_venue_id_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "stock_acts_auto_post_by_fkey"
            columns: ["auto_post_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_acts_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_acts_posted_by_fkey"
            columns: ["posted_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "stock_acts_rejected_by_fkey"
            columns: ["rejected_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_discard_reasons: {
        Row: {
          account_id: string
          deleted: boolean
          external_id: number
          hidden: boolean
          photo_required: boolean
          raw: Json
          synced_at: string
          title: string
          venue_id: string
          withdraw: boolean
        }
        Insert: {
          account_id: string
          deleted?: boolean
          external_id: number
          hidden?: boolean
          photo_required?: boolean
          raw?: Json
          synced_at?: string
          title: string
          venue_id: string
          withdraw?: boolean
        }
        Update: {
          account_id?: string
          deleted?: boolean
          external_id?: number
          hidden?: boolean
          photo_required?: boolean
          raw?: Json
          synced_at?: string
          title?: string
          venue_id?: string
          withdraw?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "stock_discard_reasons_account_id_venue_id_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      stock_store_rules: {
        Row: {
          account_id: string
          category_rules: Json
          default_store_external_id: number | null
          processing_templates: Json
          venue_id: string
        }
        Insert: {
          account_id: string
          category_rules?: Json
          default_store_external_id?: number | null
          processing_templates?: Json
          venue_id: string
        }
        Update: {
          account_id?: string
          category_rules?: Json
          default_store_external_id?: number | null
          processing_templates?: Json
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_store_rules_account_id_venue_id_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
      stock_payment_accounts: {
        Row: {
          account_id: string
          deleted: boolean
          external_id: number
          id: string
          synced_at: string
          title: string
        }
        Insert: {
          account_id: string
          deleted?: boolean
          external_id: number
          id?: string
          synced_at?: string
          title: string
        }
        Update: {
          account_id?: string
          deleted?: boolean
          external_id?: number
          id?: string
          synced_at?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_payment_accounts_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_suppliers: {
        Row: {
          account_id: string
          class_name: string
          deleted: boolean
          external_id: string
          id: string
          synced_at: string
          title: string
        }
        Insert: {
          account_id: string
          class_name: string
          deleted?: boolean
          external_id: string
          id?: string
          synced_at?: string
          title: string
        }
        Update: {
          account_id?: string
          class_name?: string
          deleted?: boolean
          external_id?: string
          id?: string
          synced_at?: string
          title?: string
        }
        Relationships: [
          {
            foreignKeyName: "stock_suppliers_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      stock_vat_rates: {
        Row: {
          account_id: string
          deleted: boolean
          external_id: number
          id: string
          synced_at: string
          value: number
        }
        Insert: {
          account_id: string
          deleted?: boolean
          external_id: number
          id?: string
          synced_at?: string
          value: number
        }
        Update: {
          account_id?: string
          deleted?: boolean
          external_id?: number
          id?: string
          synced_at?: string
          value?: number
        }
        Relationships: [
          {
            foreignKeyName: "stock_vat_rates_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
        ]
      }
      support_reports: {
        Row: {
          account_id: string | null
          attachment_path: string | null
          category: string
          created_at: string
          description: string
          github_issue_url: string | null
          id: string
          page_url: string | null
          user_id: string
        }
        Insert: {
          account_id?: string | null
          attachment_path?: string | null
          category: string
          created_at?: string
          description: string
          github_issue_url?: string | null
          id?: string
          page_url?: string | null
          user_id: string
        }
        Update: {
          account_id?: string | null
          attachment_path?: string | null
          category?: string
          created_at?: string
          description?: string
          github_issue_url?: string | null
          id?: string
          page_url?: string | null
          user_id?: string
        }
        Relationships: []
      }
      user_venue_roles: {
        Row: {
          created_at: string
          fired_at: string | null
          id: string
          invited_by: string | null
          role_id: string
          status: string
          terminal_pin: string | null
          user_id: string
          venue_id: string
        }
        Insert: {
          created_at?: string
          fired_at?: string | null
          id?: string
          invited_by?: string | null
          role_id: string
          status?: string
          terminal_pin?: string | null
          user_id: string
          venue_id: string
        }
        Update: {
          created_at?: string
          fired_at?: string | null
          id?: string
          invited_by?: string | null
          role_id?: string
          status?: string
          terminal_pin?: string | null
          user_id?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_venue_roles_invited_by_fkey"
            columns: ["invited_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_venue_roles_role_id_fkey"
            columns: ["role_id"]
            isOneToOne: false
            referencedRelation: "roles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_venue_roles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_venue_roles_venue_id_fkey"
            columns: ["venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      venue_halls: {
        Row: {
          created_at: string
          id: string
          name: string
          sort_order: number
          updated_at: string
          venue_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          name: string
          sort_order?: number
          updated_at?: string
          venue_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          sort_order?: number
          updated_at?: string
          venue_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "venue_halls_venue_id_fkey"
            columns: ["venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["id"]
          },
        ]
      }
      venue_tables: {
        Row: {
          account_id: string
          archived_at: string | null
          archived_by: string | null
          closed_on: string | null
          closed_reason: string | null
          code: string
          comfort_guests: number | null
          console: string | null
          created_at: string
          created_by: string | null
          description: string | null
          hall_id: string
          id: string
          is_vip: boolean
          max_guests: number
          min_guests: number
          name: string
          quickresto_table_id: number | null
          seating_note: string | null
          sort_order: number
          updated_at: string
          venue_id: string
          vip_hour_price: number | null
        }
        Insert: {
          account_id: string
          archived_at?: string | null
          archived_by?: string | null
          closed_on?: string | null
          closed_reason?: string | null
          code: string
          comfort_guests?: number | null
          console?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          hall_id: string
          id?: string
          is_vip?: boolean
          max_guests: number
          min_guests?: number
          name: string
          quickresto_table_id?: number | null
          seating_note?: string | null
          sort_order?: number
          updated_at?: string
          venue_id: string
          vip_hour_price?: number | null
        }
        Update: {
          account_id?: string
          archived_at?: string | null
          archived_by?: string | null
          closed_on?: string | null
          closed_reason?: string | null
          code?: string
          comfort_guests?: number | null
          console?: string | null
          created_at?: string
          created_by?: string | null
          description?: string | null
          hall_id?: string
          id?: string
          is_vip?: boolean
          max_guests?: number
          min_guests?: number
          name?: string
          quickresto_table_id?: number | null
          seating_note?: string | null
          sort_order?: number
          updated_at?: string
          venue_id?: string
          vip_hour_price?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "venue_tables_account_id_venue_id_fkey"
            columns: ["account_id", "venue_id"]
            isOneToOne: false
            referencedRelation: "venues"
            referencedColumns: ["account_id", "id"]
          },
          {
            foreignKeyName: "venue_tables_archived_by_fkey"
            columns: ["archived_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "venue_tables_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "venue_tables_venue_id_hall_id_fkey"
            columns: ["venue_id", "hall_id"]
            isOneToOne: false
            referencedRelation: "venue_halls"
            referencedColumns: ["venue_id", "id"]
          },
        ]
      }
      venues: {
        Row: {
          account_id: string
          address: string | null
          archived_at: string | null
          archived_by: string | null
          comment: string | null
          created_at: string
          currency: string
          default_legal_entity_id: string | null
          id: string
          inventory_exclusions_from: string | null
          logo_url: string | null
          name: string
          phone: string | null
          timezone: string
          type: Database["public"]["Enums"]["venue_type"]
          website: string | null
          working_hours: Json | null
        }
        Insert: {
          account_id: string
          address?: string | null
          archived_at?: string | null
          archived_by?: string | null
          comment?: string | null
          created_at?: string
          currency?: string
          default_legal_entity_id?: string | null
          id?: string
          inventory_exclusions_from?: string | null
          logo_url?: string | null
          name: string
          phone?: string | null
          timezone?: string
          type?: Database["public"]["Enums"]["venue_type"]
          website?: string | null
          working_hours?: Json | null
        }
        Update: {
          account_id?: string
          address?: string | null
          archived_at?: string | null
          archived_by?: string | null
          comment?: string | null
          created_at?: string
          currency?: string
          default_legal_entity_id?: string | null
          id?: string
          inventory_exclusions_from?: string | null
          logo_url?: string | null
          name?: string
          phone?: string | null
          timezone?: string
          type?: Database["public"]["Enums"]["venue_type"]
          website?: string | null
          working_hours?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "venues_account_id_fkey"
            columns: ["account_id"]
            isOneToOne: false
            referencedRelation: "accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "venues_default_legal_entity_tenant_fkey"
            columns: ["account_id", "default_legal_entity_id"]
            isOneToOne: false
            referencedRelation: "legal_entities"
            referencedColumns: ["account_id", "id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      accept_invitation: {
        Args: { p_invitation_id: string }
        Returns: undefined
      }
      auto_archive_old_notifications: {
        Args: Record<string, never>
        Returns: number
      }
      apply_transaction_balance_delta: {
        Args: { p_bank_account_id: string; p_delta: number }
        Returns: undefined
      }
      bank_account_balance_at: {
        Args: { p_bank_account_id: string; p_date: string }
        Returns: number | null
      }
      bank_account_reconciliation_history: {
        Args: { p_bank_account_id: string; p_limit?: number }
        Returns: {
          id: string
          balance_date: string
          bank_balance: number
          calculated_balance: number
          current_calculated_balance: number | null
          source: "manual" | "bank"
          note: string | null
          created_at: string
          created_by: string | null
        }[]
      }
      complete_owner_onboarding:
        | {
            Args: {
              p_account_logo: string
              p_account_name: string
              p_currency?: string
              p_legal_form: Database["public"]["Enums"]["legal_form_enum"]
              p_legal_inn: string
              p_legal_name: string
              p_timezone?: string
              p_venue_address: string
              p_venue_name: string
              p_venue_phone: string
              p_venue_type: Database["public"]["Enums"]["venue_type"]
              p_venue_website?: string
              p_working_hours?: Json
            }
            Returns: Json
          }
        | {
            Args: {
              p_account_logo: string
              p_account_name: string
              p_currency: string
              p_timezone: string
              p_venue_address: string
              p_venue_name: string
              p_venue_phone: string
              p_venue_type: Database["public"]["Enums"]["venue_type"]
              p_working_hours: Json
            }
            Returns: Json
          }
      copy_role_permissions: {
        Args: { p_source_role_id: string; p_target_role_id: string }
        Returns: undefined
      }
      venue_delete_blockers: {
        Args: { p_venue_id: string }
        Returns: { table_name: string; row_count: number }[]
      }
      role_delete_blockers: {
        Args: { p_role_id: string }
        Returns: { table_name: string; row_count: number }[]
      }
      venue_tables_reorder: {
        Args: { p_ids: string[]; p_venue: string }
        Returns: undefined
      }
      workstation_activate: {
        Args: { p_code_hash: string; p_ip: string | null; p_key_hash: string }
        Returns: Json
      }
      workstation_check_in: {
        Args: { p_ip: string | null; p_key_hash: string; p_pin: string; p_station: string }
        Returns: Json
      }
      workstation_check_in_self: {
        Args: { p_station: string; p_user: string }
        Returns: Json
      }
      workstation_context: { Args: never; Returns: Json }
      workstation_create: {
        Args: { p_name: string; p_venue: string }
        Returns: Json
      }
      workstation_flag_foreign: { Args: { p_session: string }; Returns: undefined }
      workstation_list: { Args: { p_venue: string }; Returns: Json }
      workstation_new_code: { Args: { p_station: string }; Returns: Json }
      workstation_pin_login: {
        Args: { p_ip: string | null; p_key_hash: string; p_pin: string; p_station: string }
        Returns: Json
      }
      workstation_revoke: { Args: { p_station: string }; Returns: undefined }
      workstation_session_close: {
        Args: { p_reason: string; p_session: string; p_station?: string }
        Returns: undefined
      }
      workstation_session_open: {
        Args: { p_session: string; p_station: string; p_user: string }
        Returns: undefined
      }
      workstation_touch: {
        Args: {
          p_ip: string | null
          p_key_hash: string
          p_new_key_hash: string | null
          p_session: string | null
          p_station: string
        }
        Returns: Json
      }
      station_news_state: { Args: never; Returns: Json }
      station_news_mark: { Args: { p_ids: string[]; p_event: string }; Returns: undefined }
      station_home_blocks: { Args: { p_venue?: string | null }; Returns: Json }
      station_home_set: { Args: { p_blocks: Json; p_venue: string }; Returns: Json }
      station_check_in_sound: { Args: { p_venue?: string | null }; Returns: boolean }
      station_check_in_sound_set: { Args: { p_on: boolean; p_venue: string }; Returns: boolean }
      station_home_metrics: { Args: never; Returns: Json }
      station_home_shift: { Args: never; Returns: Json }
      station_home_payouts: { Args: never; Returns: Json }
      station_payout_hand_out: {
        Args: { p_done: boolean; p_row: string }
        Returns: Json
      }
      has_venue_permission: {
        Args: { p_venue_id: string; p_permission_code: string }
        Returns: boolean
      }
      crm_venue_business_date: {
        Args: { p_venue: string }
        Returns: string
      }
      crm_guest_search: {
        Args: { p_venue: string; p_query: string }
        Returns: Json
      }
      crm_guest_visit_extras: {
        Args: { p_before?: string | null; p_guests: string[]; p_venue: string }
        Returns: Json
      }
      crm_hall_day: { Args: { p_date: string; p_venue: string }; Returns: Json }
      crm_hall_month_load: { Args: { p_month: string; p_venue: string }; Returns: Json }
      crm_table_set_closed_today: {
        Args: { p_closed: boolean; p_reason: string; p_table: string; p_venue: string }
        Returns: Json
      }
      crm_reservation_command: {
        Args: {
          p_action: string
          p_id: string
          p_input: Json
          p_request: string
          p_revision: number
          p_venue: string
        }
        Returns: Json
      }
      crm_reservation_pass: {
        Args: { p_id: string; p_ordered: boolean; p_venue: string }
        Returns: Json
      }
      finance_posting_rules_reorder: {
        Args: { p_ids: string[] }
        Returns: undefined
      }
      finance_recurring_materialize_all: { Args: never; Returns: number }
      finance_recurring_materialize_mine: { Args: never; Returns: number }
      finance_recurring_next_due: { Args: { p_template_id: string }; Returns: string }
      finance_recurring_post: {
        Args: {
          p_occurrence: string
          p_amount: number
          p_date: string
          p_bank_account: string
          p_category: string | null
          p_counterparty: string | null
          p_venue: string | null
          p_description: string | null
        }
        Returns: string
      }
      finance_restore_transaction: {
        Args: { p_id: string }
        Returns: number
      }
      finance_soft_delete_transaction: {
        Args: { p_id: string }
        Returns: number
      }
      get_active_account_id: { Args: never; Returns: string }
      get_active_account_timezone: { Args: never; Returns: string }
      get_active_legal_entity_id: { Args: never; Returns: string }
      get_active_venue_id: { Args: never; Returns: string }
      get_effective_role_permissions: {
        Args: { p_role_ids?: string[] }
        Returns: {
          granted: boolean
          permission_id: string
          role_id: string
        }[]
      }
      get_fired_staff: {
        Args: { p_venue_id: string }
        Returns: {
          avatar_url: string
          email: string
          fired_at: string
          first_name: string
          last_name: string
          role_code: string
          role_id: string
          role_name: string
          user_id: string
          uvr_id: string
        }[]
      }
      get_user_venues: {
        Args: never
        Returns: {
          role_code: string
          role_name: string
          venue_id: string
          venue_name: string
          venue_type: string
        }[]
      }
      get_venue_staff: {
        Args: { p_venue_id: string }
        Returns: {
          avatar_url: string
          birth_date: string
          department_id: string | null
          department_name: string | null
          email: string
          employment_date: string
          first_name: string
          gender: string
          joined_at: string
          last_name: string
          phone: string
          role_code: string
          role_id: string
          role_name: string
          telegram_id: string
          user_id: string
          uvr_id: string
        }[]
      }
      get_departments_with_counts: {
        Args: { p_venue_id?: string | null }
        Returns: {
          description: string | null
          head_role_id: string | null
          head_role_name: string | null
          icon: string | null
          icon_color: string | null
          id: string
          name: string
          roles_count: number
          staff_count: number
        }[]
      }
      get_department_heads: {
        Args: { p_department_id: string }
        Returns: {
          avatar_url: string | null
          first_name: string | null
          last_name: string | null
          role_id: string
          role_name: string
          user_id: string
          venue_id: string
          venue_name: string
        }[]
      }
      has_permission: { Args: { permission_code: string }; Returns: boolean }
      hide_system_role: { Args: { p_role_id: string }; Returns: undefined }
      is_account_owner: { Args: { p_account_id: string }; Returns: boolean }
      is_station_session: { Args: never; Returns: boolean }
      kb_get_ancestors: {
        Args: { p_page_id: string }
        Returns: {
          depth: number
          icon: string
          icon_color: string
          id: string
          slug: string
          title: string
        }[]
      }
      kb_list_account_members: {
        Args: { p_limit?: number; p_query: string }
        Returns: {
          avatar_url: string | null
          first_name: string
          id: string
          last_name: string
        }[]
      }
      kb_resolve_users_by_ids: {
        Args: { p_user_ids: string[] }
        Returns: {
          id: string
          first_name: string | null
          last_name: string | null
          avatar_url: string | null
        }[]
      }
      kb_list_required_reading_stats: {
        Args: { p_page_id: string }
        Returns: {
          user_id: string
          first_name: string | null
          last_name: string | null
          avatar_url: string | null
          read_at: string | null
          read_version: number | null
          status: "read" | "reread" | "unread"
          role_name: string | null
        }[]
      }
      kb_required_reading_overview: {
        Args: { p_page_id?: string }
        Returns: {
          page_id: string
          slug: string
          title: string
          icon: string | null
          icon_color: string | null
          current_version: number
          total: number
          read_count: number
          reread_count: number
          unread_count: number
          stale_count: number
          remind_count: number
          changed_after_read: boolean
          viewer_stale: boolean
          reminded_at: string | null
        }[]
      }
      kb_analytics_page_stats: {
        Args: { p_since: string; p_until: string | null }
        Returns: { page_id: string; total_seconds: number; sessions: number; readers: number }[]
      }
      kb_analytics_month_stats: {
        Args: { p_since: string }
        Returns: { month: string; total_seconds: number; sessions: number; readers: number }[]
      }
      kb_analytics_window_totals: {
        Args: { p_since: string; p_until: string | null }
        Returns: {
          readers: number
          roster_readers: number
          roster_total: number
          total_seconds: number
          sessions: number
        }[]
      }
      kb_request_reread: { Args: { p_page_id: string }; Returns: number }
      kb_dismiss_reread: { Args: { p_page_id: string }; Returns: undefined }
      kb_remind_unread: { Args: { p_page_id: string }; Returns: number }
      kb_comment_react: {
        Args: { p_comment_id: string; p_emoji: string }
        Returns: undefined
      }
      kb_comment_unreact: {
        Args: { p_comment_id: string; p_emoji: string }
        Returns: undefined
      }
      kb_duplicate_cascade: {
        Args: { p_id: string }
        Returns: { new_id: string; new_slug: string }[]
      }
      kb_generate_slug: { Args: Record<string, never>; Returns: string }
      kb_move_page: {
        Args: {
          p_id: string
          p_new_parent_id: string | null
          p_new_sibling_order: string[]
        }
        Returns: string
      }
      kb_reorder_siblings: {
        Args: { p_parent_id: string | null; p_ordered_ids: string[] }
        Returns: number
      }
      kb_record_page_view: {
        Args: {
          p_page_id: string
          p_started_at: string
          p_ended_at: string
        }
        Returns: string | null
      }
      kb_emit_comment_mentions: {
        Args: { p_comment_id: string; p_user_ids: string[] }
        Returns: undefined
      }
      kb_emit_page_mentions: {
        Args: {
          p_page_id: string
          p_user_ids: string[]
          p_version_number?: number | null
        }
        Returns: number
      }
      kb_set_page_lock: {
        Args: { p_page_id: string; p_locked: boolean }
        Returns: undefined
      }
      kb_set_page_show_children: {
        Args: { p_page_id: string; p_show_children: boolean }
        Returns: undefined
      }
      kb_get_page_view_data: {
        Args: { p_page_id: string }
        Returns: Json
      }
      kb_create_page_comment: {
        Args: { p_body: Json; p_page_id: string }
        Returns: {
          author_id: string
          body: Json
          created_at: string
          deleted_at: string | null
          id: string
          reactions: Json
          thread_id: string
          updated_at: string
        }[]
      }
      kb_list_page_comments: {
        Args: { p_page_id: string }
        Returns: {
          author_id: string
          body: Json
          created_at: string
          deleted_at: string | null
          id: string
          reactions: Json
          thread_id: string
          updated_at: string
        }[]
      }
      kb_register_attachment: {
        Args: {
          p_storage_path: string
          p_name: string
          p_mime_type: string
          p_size_bytes: number
          p_page_id: string
        }
        Returns: string
      }
      kb_replace_page_embeddings: {
        Args: {
          p_page_id: string
          p_expected_updated_at: string | null
          p_chunks: Json
        }
        Returns: string
      }
      kb_empty_trash: { Args: Record<string, never>; Returns: number }
      kb_hard_delete_cascade: { Args: { p_id: string }; Returns: number }
      kb_restore_cascade: { Args: { p_id: string }; Returns: number }
      kb_restore_page_version: {
        Args: {
          p_link_targets: string[]
          p_page_id: string
          p_plain_text: string
          p_version_number: number
        }
        Returns: number
      }
      kb_list_page_updates: {
        Args: { p_limit?: number; p_page_id: string }
        Returns: {
          action_code: string
          actor_avatar_url: string | null
          actor_first_name: string | null
          actor_id: string | null
          actor_last_name: string | null
          created_at: string
          details: Json
          id: string
          source: string
        }[]
      }
      kb_save_page: {
        Args: {
          p_content: Json
          p_force_new_version?: boolean
          p_icon: string
          p_icon_color: string
          p_id: string
          p_link_targets: string[]
          p_plain_text: string
          p_title: string
        }
        Returns: number | null
      }
      kb_save_page_properties: {
        Args: {
          p_force_new_version?: boolean
          p_id: string
          p_properties: Json
        }
        Returns: number | null
      }
      kb_save_page_comment_only: {
        Args: {
          p_content: Json
          p_icon: string
          p_icon_color: string
          p_id: string
          p_plain_text: string
          p_title: string
        }
        Returns: number
      }
      kb_search: {
        Args: { p_limit?: number; p_query: string }
        Returns: {
          icon: string
          icon_color: string
          id: string
          rank: number
          slug: string
          snippet: string
          title: string
        }[]
      }
      kb_deleted_page_slug_exists: {
        Args: { p_slug: string }
        Returns: boolean
      }
      kb_my_active_seconds: {
        Args: { p_page_id: string }
        Returns: number
      }
      kb_threads_set_positions_batch: {
        Args: { p_positions: Json }
        Returns: undefined
      }
      kb_search_embeddings: {
        Args: { p_limit?: number; p_query_embedding: string }
        Returns: {
          chunk_index: number
          content_chunk: string
          page_icon: string | null
          page_icon_color: string | null
          page_id: string
          page_slug: string
          page_title: string
          similarity: number
        }[]
      }
      kb_soft_delete_cascade: { Args: { p_id: string }; Returns: number }
      list_my_permissions: { Args: Record<string, never>; Returns: string[] }
      payroll_claim_adjustment_notification: {
        Args: Record<string, never>
        Returns: Json
      }
      payroll_finish_adjustment_notification: {
        Args: {
          p_account: string
          p_adjustment: string
          p_error: string | null
          p_message_id: number | null
        }
        Returns: undefined
      }
      payroll_official_command: {
        Args: { p_action: string; p_input: Json }
        Returns: string
      }
      payroll_official_expected: {
        Args: { p_from: string; p_to: string }
        Returns: {
          agency: boolean
          days_in_month: number
          days_paid: number | null
          employee_id: string
          employment_id: string
          gross: number | null
          kind: string
          month: string
        }[]
      }
      payroll_official_change_account: {
        Args: { p_input: Json }
        Returns: string[]
      }
      payroll_official_run: {
        Args: { p_now?: string }
        Returns: Json
      }
      payroll_official_skip: { Args: { p_id: string }; Returns: undefined }
      payroll_payout_issue: { Args: { p_input: Json }; Returns: string }
      payroll_payout_plan_save: { Args: { p_input: Json }; Returns: string }
      payroll_payout_plan_state: {
        Args: { p_plan: string; p_state: string }
        Returns: undefined
      }
      payroll_payout_row_update: {
        Args: { p_amount: number; p_pay_date: string | null; p_row: string }
        Returns: undefined
      }
      payroll_payout_save_settings: { Args: { p_input: Json }; Returns: undefined }
      payroll_record_official_payment: {
        Args: { p_input: Json }
        Returns: string
      }
      payroll_save_fines_chat: {
        Args: { p_chat_id: string | null; p_enabled: boolean }
        Returns: undefined
      }
      log_audit: {
        Args: {
          p_action_code: string
          p_details?: Json
          p_entity_id: string
          p_entity_type: string
        }
        Returns: undefined
      }
      grant_own_role_permissions: {
        Args: { p_role_id: string }
        Returns: undefined
      }
      sales_my_upsells: {
        Args: { p_month: string }
        Returns: { amount: number | null; business_date: string; known: boolean }[]
      }
      set_effective_role_permission: {
        Args: { p_granted: boolean; p_permission_id: string; p_role_id: string }
        Returns: undefined
      }
      staff_begin_termination: {
        Args: { p_official_end?: string; p_reason: string; p_uvr: string }
        Returns: string
      }
      stock_count_command: {
        Args: { p_action: string; p_input: Json }
        Returns: Json
      }
      stock_count_retry: {
        Args: { p_commit: string }
        Returns: undefined
      }
      stock_act_save: {
        Args: {
          p_act: string | null
          p_comment: string | null
          p_from_phone?: boolean
          p_kind: string
          p_lines: Json
          p_occurred_at?: string | null
          p_photos?: Json | null
          p_reason?: number | null
          p_request_key: string
          p_revision: number | null
          p_template?: string | null
          p_venue: string
        }
        Returns: Json
      }
      stock_processing_settings_save: {
        Args: { p_templates: Json; p_venue: string }
        Returns: undefined
      }
      stock_acts_settings_save: {
        Args: { p_category_rules: Json; p_default_store: number | null; p_reasons: Json; p_venue: string }
        Returns: undefined
      }
      stock_act_delete: {
        Args: { p_act: string; p_revision: number }
        Returns: number[]
      }
      stock_act_reject: {
        Args: { p_act: string; p_reason: string; p_revision: number }
        Returns: undefined
      }
      stock_act_set_payer: {
        Args: { p_act: string; p_key: string | null; p_pool: string | null }
        Returns: undefined
      }
      stock_act_mark_posting: {
        Args: { p_act: string; p_key?: string | null; p_pool?: string | null; p_revision: number }
        Returns: Json
      }
      stock_act_mark_posted: { Args: { p_act: string }; Returns: undefined }
      stock_act_mark_unposted: { Args: { p_act: string }; Returns: undefined }
      stock_acts_pending: { Args: { p_venue: string }; Returns: Json }
      stock_supply_save: {
        Args: {
          p_act: string | null
          p_comment: string | null
          p_lines: Json
          p_number: string
          p_occurred_at?: string
          p_photos?: Json
          p_request_key: string
          p_revision: number
          p_store: number
          p_supplier: string
          p_venue: string
        }
        Returns: Json
      }
      stock_supply_hints: { Args: { p_venue: string }; Returns: Json }
      stock_supply_number_seen: {
        Args: { p_except?: string; p_number: string; p_venue: string }
        Returns: Json
      }
      stock_supply_recheck: { Args: { p_limit?: number }; Returns: string[] }
      stock_supply_payment_begin: {
        Args: {
          p_account?: number
          p_paid: boolean
          p_paid_at?: string
          p_row: string
          p_venue: string
        }
        Returns: string
      }
      stock_supply_payment_finish: {
        Args: {
          p_intent: string
          p_own: boolean
          p_qr: number
          p_seen?: string
          p_state: Json
          p_user?: string
          p_venue: string
        }
        Returns: boolean
      }
      stock_supply_payment_pending: {
        Args: { p_limit?: number }
        Returns: {
          account_id: string
          pending: Json
          qr_id: number
          venue_id: string
        }[]
      }
      stock_supply_payment_target: {
        Args: { p_row: string; p_venue: string }
        Returns: Json
      }
      stock_supply_refresh: { Args: { p_venue: string }; Returns: string }
      stock_supply_unpost_check: { Args: { p_act: string }; Returns: undefined }
      stock_act_record_send: {
        Args: {
          p_act: string
          p_docs: Json
          p_error: string | null
          p_hold?: boolean
          p_revision: number
          p_status: string
        }
        Returns: undefined
      }
    }
    Enums: {
      attachment_document_type_enum:
        | "receipt"
        | "contract"
        | "act"
        | "invoice"
        | "waybill"
        | "tax_document"
        | "registration_doc"
        | "other"
      bank_account_type_enum:
        | "checking"
        | "debit_card"
        | "cash"
        | "fund"
        | "safe"
      finance_category_type_enum: "income" | "expense"
      invitation_status: "pending" | "accepted" | "expired"
      legal_form_enum: "IP" | "OOO" | "AO" | "PAO" | "NKO" | "OTHER"
      tax_system_enum:
        | "OSN"
        | "USN_INCOME"
        | "USN_INCOME_EXPENSE"
        | "PSN"
        | "NPD"
        | "AUSN"
      transaction_source_enum: "manual" | "quickresto" | "import" | "bank_sync"
      transaction_type_enum: "income" | "expense" | "transfer"
      venue_type:
        | "restaurant"
        | "bar"
        | "cafe"
        | "club"
        | "other"
        | "snack_bar"
        | "hookah"
        | "pastry_shop"
        | "coffee_shop"
        | "pub"
        | "pizzeria"
        | "canteen"
        | "fast_food"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  graphql_public: {
    Enums: {},
  },
  public: {
    Enums: {
      attachment_document_type_enum: [
        "receipt",
        "contract",
        "act",
        "invoice",
        "waybill",
        "tax_document",
        "registration_doc",
        "other",
      ],
      bank_account_type_enum: [
        "checking",
        "debit_card",
        "cash",
        "fund",
        "safe",
      ],
      finance_category_type_enum: ["income", "expense"],
      invitation_status: ["pending", "accepted", "expired"],
      legal_form_enum: ["IP", "OOO", "AO", "PAO", "NKO", "OTHER"],
      tax_system_enum: [
        "OSN",
        "USN_INCOME",
        "USN_INCOME_EXPENSE",
        "PSN",
        "NPD",
        "AUSN",
      ],
      transaction_source_enum: ["manual", "quickresto", "import", "bank_sync"],
      transaction_type_enum: ["income", "expense", "transfer"],
      venue_type: [
        "restaurant",
        "bar",
        "cafe",
        "club",
        "other",
        "snack_bar",
        "hookah",
        "pastry_shop",
        "coffee_shop",
        "pub",
        "pizzeria",
        "canteen",
        "fast_food",
      ],
    },
  },
} as const


export interface WorkingHoursDay {
  open?: string
  close?: string
  closed: boolean
}

export interface WorkingHours {
  mon?: WorkingHoursDay
  tue?: WorkingHoursDay
  wed?: WorkingHoursDay
  thu?: WorkingHoursDay
  fri?: WorkingHoursDay
  sat?: WorkingHoursDay
  sun?: WorkingHoursDay
}

// ─── Hand-added enum aliases ─────────────────────────────────────────────────
export type VenueType        = Database["public"]["Enums"]["venue_type"]
export type InvitationStatus = Database["public"]["Enums"]["invitation_status"]
export type LegalForm        = Database["public"]["Enums"]["legal_form_enum"]
export type TaxSystem        = Database["public"]["Enums"]["tax_system_enum"]
export type BankAccountType  = Database["public"]["Enums"]["bank_account_type_enum"]
export type FinanceCategoryType = Database["public"]["Enums"]["finance_category_type_enum"]
export type TransactionType  = Database["public"]["Enums"]["transaction_type_enum"]
export type TransactionSource = Database["public"]["Enums"]["transaction_source_enum"]
export type AttachmentDocumentType = Database["public"]["Enums"]["attachment_document_type_enum"]
