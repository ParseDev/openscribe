module Api
  class PatientsController < ApplicationController
    before_action :set_patient, only: %i[show update]

    # GET /api/patients?q= — the signed-in user's patients for the visit
    # patient picker, most recently seen first.
    def index
      patients = Current.user.patients.search(params[:q]).order(updated_at: :desc).limit(50)
      render json: patients.map { |patient| payload(patient) }
    end

    def show
      render json: payload(@patient)
    end

    def create
      patient = Current.user.patients.create!(patient_params)
      render json: payload(patient), status: :created
    rescue ActiveRecord::RecordInvalid => e
      render json: { errors: e.record.errors.full_messages }, status: :unprocessable_entity
    end

    def update
      @patient.update!(patient_params)
      render json: payload(@patient)
    rescue ActiveRecord::RecordInvalid => e
      render json: { errors: e.record.errors.full_messages }, status: :unprocessable_entity
    end

    private

    def set_patient
      @patient = Current.user.patients.find_by!(uuid: params[:id].to_s)
    end

    def patient_params
      params.expect(patient: [:name])
    end

    def payload(patient)
      patient.as_json(only: %w[name updated_at]).merge("id" => patient.uuid)
    end
  end
end
